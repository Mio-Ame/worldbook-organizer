import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { installMaterialClock, shellBlur } from './r16-material-clock.mjs';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const pluginRoot = resolve(process.env.WBO_C_PLUGIN_DIR || '.');
const load = (name) => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

const sourceFiles = ['manifest.json', 'index.js', 'src/native-filter.js', 'src/native-filter/bar-mount.js',
    'styles/10-base-window.css', 'styles/30-dropdown-select2.css'];
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const contrastRatio = (foreground, background) => {
    const channels = (value) => {
        const parts = value.match(/rgba?\(([^)]+)\)/)?.[1].split(/[\s,/]+/).map(Number);
        return parts?.length >= 3 ? parts.slice(0, 3) : null;
    };
    const fg = channels(foreground);
    const bg = channels(background);
    if (!fg || !bg) return null;
    const luminance = (rgb) => rgb.reduce((sum, channel, index) => {
        const value = channel / 255;
        return sum + [0.2126, 0.7152, 0.0722][index] * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    }, 0);
    const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
};
const expectedHashes = Object.fromEntries(sourceFiles.map((file) => [file, sha256(readFileSync(resolve(pluginRoot, file)))]));
const manifest = JSON.parse(readFileSync(resolve(pluginRoot, 'manifest.json'), 'utf8'));
const books = Array.from({ length: 40 }, (_, index) => 'R275材质书-' + String(index + 1).padStart(2, '0'));
const groups = Array.from({ length: 8 }, (_, index) => ({ id: 'r275-group-' + index, name: '主题分组-' + index }));
const seed = {
    characters: [],
    // Keep ordinary group rows in the scrollable sections so the sticky-title probe can hand off between groups.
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
        groups,
        assignments: Object.fromEntries(books.map((name, index) => [name, groups[Math.floor(index / 5)].id])),
    },
};

const paperSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#fff4f2"/><path d="M0 0h16v16H0zm16 16h16v16H16z" fill="#f0c6cf"/></svg>';
const paperTexture = 'url("data:image/svg+xml,' + encodeURIComponent(paperSvg) + '")';
const alternatePaperSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#e4f4ff"/><path d="M0 0h16v16H0zm16 16h16v16H16z" fill="#78b9e2"/><text x="1" y="30">R275ALT</text></svg>';
const alternatePaperTexture = 'url("data:image/svg+xml,' + encodeURIComponent(alternatePaperSvg) + '")';
const daylightCss = [
    ':root{--SmartThemeBodyColor:rgba(28,30,38,.9)!important;--SmartThemeBlurTintColor:rgba(255,255,255,.4)!important;--SmartThemeChatTintColor:rgba(155,179,207,.21)!important;--SmartThemeBorderColor:rgba(28,30,38,.2)!important}',
    'html,body{background:#536b86!important;color:rgb(28,30,38)!important}',
    '#WorldInfo{color:rgba(28,30,38,.9)!important;background-color:rgba(255,255,255,.4)!important;background-image:none!important;backdrop-filter:blur(10px)!important;-webkit-backdrop-filter:blur(10px)!important}',
    '.select2-dropdown{color:rgba(28,30,38,.9)!important;background-color:rgba(255,255,255,.4)!important;background-image:none!important;backdrop-filter:blur(30px)!important;-webkit-backdrop-filter:blur(30px)!important}',
    '.select2-results__options{background-color:transparent!important;background-image:none!important}',
    '.select2-results__option--selectable{background-color:transparent!important}',
    '.select2-search--dropdown,.wbo-global-search{background-color:rgba(155,179,207,.21)!important}',
].join('\n');
const pinkDrawerCss = [
    ':root{--SmartThemeBodyColor:rgb(99,66,54)!important;--SmartThemeBlurTintColor:rgb(255,253,247)!important;--SmartThemeChatTintColor:transparent!important;--SmartThemeBorderColor:rgba(99,66,54,.2)!important}',
    'html,body{background:transparent!important;color:rgb(99,66,54)!important}',
    'body{position:relative!important;isolation:isolate!important}',
    'body::before{content:"";position:fixed;inset:0;z-index:-1;pointer-events:none;background:#f7e9e9!important}',
    '.drawer-content{color:rgb(99,66,54)!important;background-color:#fff4f2!important;background-image:' + paperTexture + '!important;background-size:32px 32px!important;background-repeat:repeat!important;background-position:center!important}',
    '.select2-results__options{background-color:transparent!important;background-image:none!important}',
    '.select2-results__option{color:var(--SmartThemeBodyColor)!important;background-color:var(--SmartThemeBodyColor)!important}',
    '.select2-results .select2-results__option--selectable,.select2-results .select2-results__option[data-s2-val]{background-color:unset!important;color:var(--SmartThemeBodyColor)!important}',
].join('\n');
async function withHost(viewport, run, fixture = seed) {
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { viewport, seed: createDefaultSeed(fixture) });
        const result = await run(cdp);
        assert.deepEqual(cdp.getErrors().runtimeErrors, [], 'browser runtime errors');
        return result;
    } finally {
        await cdp?.close();
        await server.stop();
    }
}

async function assertLoadedSources(cdp) {
    const runtime = await cdp.evalFn(async (files) => {
        const prefix = '/scripts/extensions/third-party/worldbook-organizer/';
        const entries = await Promise.all(files.map(async (file) => {
            const response = await fetch(prefix + file, { cache: 'no-store' });
            if (!response.ok) throw new Error(file + ' returned ' + response.status);
            const bytes = await response.arrayBuffer();
            const digest = await crypto.subtle.digest('SHA-256', bytes);
            return [file, { text: file === 'manifest.json' ? new TextDecoder().decode(bytes) : undefined,
                hash: [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('') }];
        }));
        return Object.fromEntries(entries);
    }, sourceFiles);
    const hashes = Object.fromEntries(sourceFiles.map((file) => [file, runtime[file].hash]));
    assert.deepEqual(hashes, expectedHashes, 'served plugin source must match this isolated candidate');
    const version = JSON.parse(runtime['manifest.json'].text).version;
    assert.equal(version, manifest.version, 'served plugin version must match manifest');
    return { version, hashes };
}

async function installCss(cdp, id, css) {
    await cdp.evalFn((styleId, source) => {
        const style = document.createElement('style');
        style.id = styleId;
        style.textContent = source;
        document.head.append(style);
        const host = document.getElementById('WorldInfo');
        for (const property of ['background', 'background-color', 'background-image', 'background-size',
            'background-repeat', 'background-position', 'color', 'backdrop-filter', '-webkit-backdrop-filter']) {
            host?.style.removeProperty(property);
        }
    }, id, css);
}

async function openGlobal(cdp) {
    await cdp.evalFn(() => {
        const select = jQuery('#world_info');
        if (!select.data('select2')) select.select2({ width: '100%', closeOnSelect: false });
        select.select2('open');
    });
    await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"] .wbo-global-dd-bar')));
}

async function closePrimaryGlobal(cdp) {
    await cdp.evalFn(() => jQuery('#world_info').select2('close'));
    await waitForCondition(cdp, () => !document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"]'));
}

async function openCloneGlobal(cdp, keepSelection = false) {
    await cdp.evalFn((keepSelection) => {
        const primary = document.getElementById('world_info');
        const selected = new Set([...primary.selectedOptions].map((option) => option.value));
        const clone = primary.cloneNode(true);
        clone.id = 'wbo-r275-global-clone';
        clone.removeAttribute('data-select2-id');
        clone.removeAttribute('data-wbo-global-decorated');
        clone.removeAttribute('data-wbo-dd-instance');
        clone.removeAttribute('style');
        clone.classList.remove('select2-hidden-accessible');
        for (const option of clone.options) option.selected = keepSelection && selected.has(option.value);
        document.body.append(clone);
        jQuery(clone).select2({ width: '100%', closeOnSelect: false });
        jQuery(clone).select2('open');
    }, keepSelection);
    await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown[data-wbo-instance-role="select2Clone"] .wbo-global-dd-bar')));
}

async function closeCloneGlobal(cdp) {
    await cdp.evalFn(() => jQuery('#wbo-r275-global-clone').select2('close'));
    await waitForCondition(cdp, () => !document.querySelector('.select2-dropdown[data-wbo-instance-role="select2Clone"]'));
}

async function openOrdinary(cdp) {
    await cdp.clickSelector('#wbo-mobile-editor-trigger');
    await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-mp-popover #wbo-mp-list .wbo-mp-row')));
    await pause(120);
}

async function closeOrdinary(cdp) {
    await cdp.clickSelector('#wbo-mobile-editor-trigger');
    await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-popover'));
}

async function pixelsInElement(cdp, selector, area) {
    const rect = await cdp.evalFn((targetSelector) => {
        const candidates = [...document.querySelectorAll(targetSelector)];
        const element = candidates.find((candidate) => {
            const bounds = candidate.getBoundingClientRect();
            return candidate.getClientRects().length > 0 && bounds.width > 1 && bounds.height > 1;
        });
        if (!element) return { missing: true, candidates: candidates.map((candidate) => {
            const bounds = candidate.getBoundingClientRect();
            return { className: String(candidate.className || ''), width: bounds.width, height: bounds.height,
                display: getComputedStyle(candidate).display, visibility: getComputedStyle(candidate).visibility };
        }) };
        const value = element.getBoundingClientRect();
        return { x: value.x, y: value.y, width: value.width, height: value.height };
    }, selector);
    if (!rect || rect.missing) return { found: false, selector, candidates: rect?.candidates || [] };
    return pixelsInRect(cdp, {
        x: rect.x + area.x,
        y: rect.y + area.y,
        width: Math.min(area.width, Math.max(1, rect.width - area.x)),
        height: Math.min(area.height, Math.max(1, rect.height - area.y)),
    });
}

async function pixelsInRect(cdp, rect) {
    // WHY: a style change on a bar inside a blurred/contained dropdown can leave the first CDP
    // screenshot on the pre-mutation compositor frame. Take one warm-up capture, measure the next.
    await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    return cdp.evalFn(async (png, sampleRect) => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + png;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        const sx = image.width / innerWidth, sy = image.height / innerHeight;
        const left = Math.max(0, Math.floor(sampleRect.x * sx));
        const top = Math.max(0, Math.floor(sampleRect.y * sy));
        const width = Math.max(1, Math.min(image.width - left, Math.ceil(sampleRect.width * sx)));
        const height = Math.max(1, Math.min(image.height - top, Math.ceil(sampleRect.height * sy)));
        const data = context.getImageData(left, top, width, height).data;
        const histogram = new Map();
        const sums = [0, 0, 0];
        let min = [255, 255, 255], max = [0, 0, 0], total = 0;
        for (let i = 0; i < data.length; i += 4) {
            const rgb = [data[i], data[i + 1], data[i + 2]];
            const key = rgb.join(',');
            histogram.set(key, (histogram.get(key) || 0) + 1);
            for (let channel = 0; channel < 3; channel++) {
                sums[channel] += rgb[channel];
                min[channel] = Math.min(min[channel], rgb[channel]);
                max[channel] = Math.max(max[channel], rgb[channel]);
            }
            total++;
        }
        return {
            found: true, rect: sampleRect, devicePixels: { x: left, y: top, width, height }, total,
            uniqueColors: histogram.size, commonPixels: [...histogram].sort((a, b) => b[1] - a[1]).slice(0, 8)
                .map(([rgb, count]) => ({ rgb, count })),
            average: total ? sums.map((value) => Math.round(value / total)) : null,
            channelRange: Math.max(...max) - Math.min(...min),
        };
    }, screenshot.data, rect);
}

async function surfaceOverpaintEvidence(cdp, selector, id, xOffset = 8) {
    const probeSelector = '[data-r275-paint-probe="' + id + '"]';
    const region = await cdp.evalFn((targetSelector, styleId) => {
        const target = [...document.querySelectorAll(targetSelector)].find((element) => {
            const rect = element.getBoundingClientRect();
            return element.getClientRects().length && rect.width > 0 && rect.height > 0;
        });
        if (!target) return null;
        target.dataset.r275PaintProbe = styleId;
        const properties = ['background-color', 'background-image', 'background-size', 'background-repeat',
            'background-position', 'backdrop-filter', '-webkit-backdrop-filter', 'box-shadow', 'color',
            '-webkit-text-fill-color', 'text-shadow'];
        target._wboR275SavedPaint = Object.fromEntries(properties.map((property) => [property, {
            value: target.style.getPropertyValue(property), priority: target.style.getPropertyPriority(property),
        }]));
        const children = [...target.querySelectorAll('*')];
        target._wboR275SavedChildren = children.map((child) => ({ child,
            visibility: [child.style.getPropertyValue('visibility'), child.style.getPropertyPriority('visibility')],
            color: [child.style.getPropertyValue('color'), child.style.getPropertyPriority('color')],
            textFill: [child.style.getPropertyValue('-webkit-text-fill-color'), child.style.getPropertyPriority('-webkit-text-fill-color')],
        }));
        for (const child of children) {
            child.style.setProperty('visibility', 'hidden', 'important');
            child.style.setProperty('color', 'transparent', 'important');
            child.style.setProperty('-webkit-text-fill-color', 'transparent', 'important');
        }
        target.style.setProperty('color', 'transparent', 'important');
        target.style.setProperty('-webkit-text-fill-color', 'transparent', 'important');
        target.style.setProperty('text-shadow', 'none', 'important');
        const rect = target.getBoundingClientRect();
        return { width: rect.width, height: rect.height };
    }, selector, id);
    if (!region) return { found: false, selector };
    const area = { x: Math.max(2, Math.min(xOffset, Math.floor(region.width / 2))), y: 3, width: 8, height: 6 };
    let painted;
    let underlay;
    try {
        painted = await pixelsInElement(cdp, probeSelector, area);
        await cdp.evalFn((targetSelector) => {
            const target = document.querySelector(targetSelector);
            if (!target) return;
            for (const [property, value] of Object.entries({
                'background-color': 'transparent', 'background-image': 'none',
                'backdrop-filter': 'none', '-webkit-backdrop-filter': 'none', 'box-shadow': 'none',
            })) target.style.setProperty(property, value, 'important');
        }, probeSelector);
        underlay = await pixelsInElement(cdp, probeSelector, area);
    } finally {
        await cdp.evalFn((targetSelector, styleId) => {
            const target = document.querySelector(targetSelector);
            const saved = target?._wboR275SavedPaint;
            if (saved) {
                for (const [property, value] of Object.entries(saved)) {
                    if (value.value) target.style.setProperty(property, value.value, value.priority);
                    else target.style.removeProperty(property);
                }
                delete target._wboR275SavedPaint;
            }
            for (const savedChild of target?._wboR275SavedChildren || []) {
                for (const [property, [value, priority]] of Object.entries({
                    visibility: savedChild.visibility, color: savedChild.color,
                    '-webkit-text-fill-color': savedChild.textFill,
                })) {
                    if (value) savedChild.child.style.setProperty(property, value, priority);
                    else savedChild.child.style.removeProperty(property);
                }
            }
            if (target) delete target._wboR275SavedChildren;
            target?.removeAttribute('data-r275-paint-probe');
        }, probeSelector, id);
    }
    const rgbDelta = painted?.average && underlay?.average
        ? Math.max(...painted.average.map((value, index) => Math.abs(value - underlay.average[index])))
        : null;
    return { selector, area, painted, underlay, rgbDelta };
}

/** The toolbar/heading contract: no own paint layer, so only the host shell supplies translucency. */
function assertNoOwnPaint(state, label) {
    for (const [name, part] of [['toolbar', state.bar], ['heading', state.head]]) {
        assert.ok(part, `${label}: missing ${name} sample`);
        assert.equal(part.background, 'rgba(0, 0, 0, 0)', `${label}: ${name} must not paint its own background`);
        assert.equal(part.image, 'none', `${label}: ${name} must not paint a background image`);
        assert.equal(part.backdrop, 'none', `${label}: ${name} must not add a backdrop-filter layer`);
        if (name === 'toolbar') assert.equal(part.boxShadow, 'none', `${label}: toolbar must not paint a shadow coat`);
    }
    for (const [name, parts] of [['toolbar', state.barPseudo], ['heading', state.headPseudo]]) {
        for (const part of parts || []) {
            if (!part || part.content === 'none') continue;
            assert.equal(part.background, 'rgba(0, 0, 0, 0)', `${label}: ${name} pseudo must not paint a background`);
            assert.equal(part.image, 'none', `${label}: ${name} pseudo must not paint an image`);
        }
    }
}

async function textureVariation(cdp, selector, id, area) {    await cdp.evalFn((targetSelector, styleId) => {
        const style = document.createElement('style');
        style.id = styleId;
        style.textContent = targetSelector + '>*{visibility:hidden!important;color:transparent!important;-webkit-text-fill-color:transparent!important}'
            + (document.querySelector(targetSelector)?.matches('.select2-dropdown, .wbo-mp-popover') ? '' : targetSelector + '::before,')
            + targetSelector + '::after{visibility:hidden!important}'
            + targetSelector + '{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important}';
        document.head.append(style);
    }, selector, id);
    try {
        return await pixelsInElement(cdp, selector, area);
    } finally {
        await cdp.evalFn((styleId) => document.getElementById(styleId)?.remove(), id);
    }
}

async function readSurface(cdp, role) {
    return cdp.evalFn((name) => {
        const root = name === 'ordinary'
            ? document.querySelector('.wbo-mp-popover')
            : document.querySelector('.select2-dropdown[data-wbo-instance-role="' + name + '"]');
        const bar = root?.querySelector(name === 'ordinary' ? '#wbo-mp-pills' : '.wbo-global-dd-bar');
        const list = root?.querySelector(name === 'ordinary' ? '#wbo-mp-list' : '.select2-results__options');
        const head = [...(root?.querySelectorAll(name === 'ordinary' ? '.wbo-mp-sec-head:not(.is-static)' : '.wbo-dd-group-head') || [])]
            .find((element) => { const rect = element.getBoundingClientRect(); return element.getClientRects().length && rect.width > 10 && rect.height > 10; });
        const row = [...(root?.querySelectorAll(name === 'ordinary' ? '.wbo-mp-row' : 'li.select2-results__option:not(.select2-results__option--group)') || [])]
            .find((element) => element.getClientRects().length);
        const search = name === 'ordinary'
            ? root?.querySelector('#wbo-mp-search, .wbo-mp-top')
            : [...(root?.querySelectorAll('.select2-search--dropdown, .select2-search__field, .wbo-global-search') || [])]
                .find((element) => { const rect = element.getBoundingClientRect(); return element.getClientRects().length && rect.width > 1 && rect.height > 1; });
        const paint = (element) => {
            if (!element) return null;
            const style = getComputedStyle(element);
            return { color: style.color, textFillColor: style.getPropertyValue('-webkit-text-fill-color'),
                background: style.backgroundColor, image: style.backgroundImage, backdrop: style.backdropFilter,
                boxShadow: style.boxShadow,
                rect: (() => { const rect = element.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }; })() };
        };
        const matchingPaintRules = (element) => {
            const matches = [];
            const visit = (rules) => {
                for (const rule of rules || []) {
                    if (rule.cssRules) { visit(rule.cssRules); continue; }
                    if (!rule.selectorText || !/(select2-results__group|wbo-dd-group-head|wbo-global-group-head)/.test(rule.selectorText)) continue;
                    let applies = false;
                    try { applies = element.matches(rule.selectorText); } catch { /* unsupported selector in this browser */ }
                    if (!applies) continue;
                    const declarations = ['background', 'background-color', 'background-image', 'backdrop-filter', '-webkit-backdrop-filter']
                        .map((property) => [property, rule.style.getPropertyValue(property), rule.style.getPropertyPriority(property)])
                        .filter(([, value]) => value);
                    if (declarations.length) matches.push({ selector: rule.selectorText, declarations });
                }
            };
            for (const sheet of document.styleSheets) {
                try { visit(sheet.cssRules); } catch { /* cross-origin sheet */ }
            }
            return matches;
        };
        const rail = bar?.querySelector('.wbo-dd-pill-scroll') || bar;
        const activeHeads = [...(root?.querySelectorAll('.wbo-dd-group-head[aria-expanded], .wbo-mp-sec-head[data-mp-toggle]') || [])]
            .filter((element) => element.getClientRects().length)
            .map((element) => element.getAttribute('aria-expanded'));
        return {
            role: name, host: paint(document.getElementById('WorldInfo')), root: paint(root),
            search: paint(search), bar: paint(bar), list: paint(list), head: paint(head), row: paint(row),
            activePills: bar?.querySelectorAll('.is-active, [aria-pressed="true"]').length || 0,
            pillExpandButton: Boolean(bar?.querySelector('.wbo-pill-expand-btn')),
            horizontal: rail ? { scrollWidth: rail.scrollWidth, clientWidth: rail.clientWidth, scrollLeft: rail.scrollLeft,
                overflowX: getComputedStyle(rail).overflowX } : null,
            activeHeads,
            material: root?._wboDropdownMaterialReference || null,
            surfaceSource: root?._wboDropdownSurfaceSource || null,
            shellImage: root?._wboDropdownShellImage || null,
            texture: root && getComputedStyle(root, '::before').backgroundImage,
            parentContext: root?.parentElement ? { id: root.parentElement.id || null, className: root.parentElement.className,
                inWorldInfo: Boolean(root.closest('#WorldInfo')) } : null,
            inlineHeadStyle: head?.getAttribute('style') || '',
            headClass: head?.className || '',
            headPaintRules: head ? matchingPaintRules(head) : [],
            headBaseVar: root ? getComputedStyle(root).getPropertyValue('--wbo-dropdown-head-base').trim() : '',
            headImageVar: root ? getComputedStyle(root).getPropertyValue('--wbo-dropdown-head-image').trim() : '',
            shellBaseVar: root ? getComputedStyle(root).getPropertyValue('--wbo-dropdown-shell-base').trim() : '',
            shellInkVar: root ? getComputedStyle(root).getPropertyValue('--wbo-dropdown-shell-ink').trim() : '',
            rowBaseVar: root ? getComputedStyle(root).getPropertyValue('--wbo-dropdown-row-base').trim() : '',
            headPseudo: head ? ['::before', '::after'].map((pseudo) => {
                const style = getComputedStyle(head, pseudo);
                return { content: style.content, background: style.backgroundColor, image: style.backgroundImage, border: style.borderColor };
            }) : [],
            barPseudo: bar ? ['::before', '::after'].map((pseudo) => {
                const style = getComputedStyle(bar, pseudo);
                return { content: style.content, background: style.backgroundColor, image: style.backgroundImage };
            }) : [],
        };
    }, role);
}

test('275 daylight glass: global bar and sticky heads do not add another translucent coat', async (t) => {
    const runtimeEvidence = await withHost({ ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 3 }, async (cdp) => {
        const runtime = await assertLoadedSources(cdp);
        await installCss(cdp, 'r275-daylight-glass-fixture', daylightCss);
        await openGlobal(cdp);
        const roles = ['primaryGlobal'];
        const reports = [];
        const sampleRole = async (role, sampleExpansion) => {
            const state = await readSurface(cdp, role);
            const rootSelector = '.select2-dropdown[data-wbo-instance-role="' + role + '"]';
            const barSelector = rootSelector + ' .wbo-global-dd-bar';
            const headSelector = rootSelector + ' .wbo-dd-group-head';
        const waitForBarMode = async (expanded) => {
            const started = Date.now();
            while (Date.now() - started < 5000) {
                const ready = await cdp.evalFn((name, expected) => {
                    const bar = document.querySelector('.select2-dropdown[data-wbo-instance-role="' + name + '"] .wbo-global-dd-bar');
                    return bar?.classList.contains('is-expanded') === expected;
                }, role, expanded);
                if (ready) return;
                await pause(60);
            }
            throw new Error(role + ' toolbar did not reach expanded=' + expanded);
        };
            const barPaint = await surfaceOverpaintEvidence(cdp, barSelector, 'r275-bar-' + role);
            const headPaint = await surfaceOverpaintEvidence(cdp, headSelector, 'r275-head-' + role);
            assert.ok(state.root && state.bar && state.head && state.row, role + ' material sample incomplete ' + JSON.stringify(state));
            assert.equal(state.root.backdrop, await shellBlur(cdp, 30), role + ' shell must use the device blur limit ' + JSON.stringify(state));
            assert.ok(state.activePills > 0, role + ' selected pill disappeared');
            assert.ok(barPaint.painted?.found && headPaint.painted?.found, role + ' screenshot samples missing');
            // WHY: under a 30px backdrop blur, toggling the toolbar's background re-samples the
            // compositor's backdrop layer (the same bar reads 172 over the drawer and 154 over the
            // page at baseline). Assert the actual contract instead: the bar/head own no paint layer,
            // so the only translucency is the host shell. Pixel captures stay in the diagnostics.
            assertNoOwnPaint(state, role);
            if (sampleExpansion) {
                const beforeHeads = JSON.stringify(state.activeHeads);
                assert.ok(state.pillExpandButton, role + ' fixture must expose the existing pill expand control');
                await cdp.evalFn((name) => document.querySelector('.select2-dropdown[data-wbo-instance-role="' + name + '"] .wbo-pill-expand-btn').click(), role);
                await waitForBarMode(true);
                const expanded = await readSurface(cdp, role);
                const expandedBar = await surfaceOverpaintEvidence(cdp, barSelector, 'r275-bar-expanded-' + role);
                const expandedHead = await surfaceOverpaintEvidence(cdp, headSelector, 'r275-head-expanded-' + role);
                assertNoOwnPaint(expanded, role + ' expanded');
                assert.deepEqual(expanded.activeHeads, JSON.parse(beforeHeads), role + ' expanding the pill rail changed group-fold state');
                assert.ok(expanded.activePills > 0, role + ' expansion lost the selected pill');
                reports.push({ role, state, barPaint, headPaint, expanded: { state: expanded, barPaint: expandedBar, headPaint: expandedHead } });
                await cdp.evalFn((name) => document.querySelector('.select2-dropdown[data-wbo-instance-role="' + name + '"] .wbo-pill-expand-btn').click(), role);
                await waitForBarMode(false);
            } else reports.push({ role, state, barPaint, headPaint });
        };
        await sampleRole('primaryGlobal', true);
        await closePrimaryGlobal(cdp);
        await openCloneGlobal(cdp);
        await sampleRole('select2Clone', false);
        await closeCloneGlobal(cdp);
        await openOrdinary(cdp);
        const ordinary = await readSurface(cdp, 'ordinary');
        assert.ok(ordinary.root && ordinary.search && ordinary.head && ordinary.row, 'ordinary daylight picker must remain a live control ' + JSON.stringify(ordinary));
        assert.match(ordinary.head.background, /^rgb\(/, 'ordinary header must be opaque');
        assert.equal(ordinary.root.backdrop, await shellBlur(cdp, 30), 'ordinary shell must use the device blur limit ' + JSON.stringify(ordinary));
        t.diagnostic(JSON.stringify({ runtime, reports, ordinary }));
        await closeOrdinary(cdp);
        return runtime;
    });
    assert.equal(runtimeEvidence.version, manifest.version);
});

async function checkExternalSlot(cdp, role) {
    const selector = '.select2-dropdown[data-wbo-instance-role="' + role + '"]';
    const move = async group => cdp.evalFn(async (selector, group) => {
        const root = document.querySelector(selector);
        const list = root.querySelector('.select2-results__options');
        const head = list.querySelector('[data-wbo-dd-group="' + group + '"]');
        const row = head.nextElementSibling;
        const slot = root.querySelector('.wbo-ext-sticky-slot');
        const frame = () => new Promise(requestAnimationFrame);
        if (head.getAttribute('aria-expanded') === 'false') {
            head.click();
            await frame();
        }
        if (!root.querySelector('.r16-marker-style')) {
            const style = document.createElement('style');
            style.className = 'r16-marker-style';
            style.textContent = '.r16-tagged {position: relative} .r16-marker {position:absolute;inset:0 20%;background:#ff00ff;pointer-events:none}';
            root.append(style);
        }
        row.classList.add('r16-tagged');
        row.append(Object.assign(document.createElement('span'), {className: 'r16-marker'}));
        list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top + 8;
        await frame(); await frame(); await frame();
        const h = slot.getBoundingClientRect();
        const r = row.getBoundingClientRect();
        const y = Math.max(list.getBoundingClientRect().top, r.top);
        const x = r.left + r.width / 2;
        const btn = slot.querySelector('button');
        return { id: btn.dataset.wboDdGroup, visible: !slot.hidden && h.height > 0,
            occlusion: list._wboGlobalTitleOcclusion,
            hit: document.elementFromPoint(x, y + 5)?.closest('li') === row,
            headHit: document.elementFromPoint(x, h.bottom - 5)?.closest('button') === btn,
            covered: {x, y: h.bottom - 8, width: 24, height: 5},
            exposed: {x, y: y + 3, width: 24, height: 5},
            gap: list.getBoundingClientRect().top - h.bottom,
            rowHeight: r.height, title: btn.textContent, label: head.textContent };
    }, selector, group);
    const marker = pixels => pixels.commonPixels.find(p => p.rgb === '255,0,255')?.count || 0;
    let previous;
    for (const group of ['r275-group-0', 'r275-group-1']) {
        const state = await move(group);
        assert.ok(state.visible && state.hit && state.headHit && state.gap >= -1, JSON.stringify(state));
        assert.equal(state.occlusion.externalSticky, true);
        assert.equal(state.occlusion.activeGroup, group);
        assert.equal(state.occlusion.clippedRows, 0);
        assert.equal(state.occlusion.clippedTitles, 0);
        assert.equal(state.id, group);
        assert.ok(state.title.includes(groups[Number(group.at(-1))].name));
        if (previous) assert.ok(!state.title.includes(previous));
        previous = groups[Number(group.at(-1))].name;
        assert.equal(marker(await pixelsInRect(cdp, state.covered)), 0);
        assert.ok(marker(await pixelsInRect(cdp, state.exposed)) > 0);
    }
    const result = await cdp.evalFn(async selector => {
        const root = document.querySelector(selector);
        const list = root.querySelector('.select2-results__options');
        const slot = root.querySelector('.wbo-ext-sticky-slot');
        const frame = () => new Promise(requestAnimationFrame);
        const group = () => list.querySelector('[data-wbo-dd-group="r275-group-1"]');
        slot.querySelector('button').click();
        await frame(); await frame();
        const folded = group().getAttribute('aria-expanded');
        group().click();
        await frame();
        list.scrollTop = 0;
        await frame(); await frame();
        root.querySelectorAll('.r16-marker, .r16-marker-style').forEach(el => el.remove());
        root.querySelectorAll('.r16-tagged').forEach(el => el.classList.remove('r16-tagged'));
        return {folded, restored: group().getAttribute('aria-expanded'), top: list.scrollTop, hidden: slot.hidden};
    }, selector);
    assert.deepEqual(result, {folded:'false', restored:'true', top:0, hidden:true});
}

// Exercise the retained inline clipping engine against the same rows and real sticky CSS.
async function enableInlineFixture(cdp, role) {
    await cdp.evalFn(async role => {
        const { installGlobalScrollOcclusion } = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter/scroll-occlusion.js');
        const root = document.querySelector('.select2-dropdown[data-wbo-instance-role="' + role + '"]');
        delete root.dataset.wboExtSticky;
        const style = document.createElement('style');
        style.textContent = '.wbo-ext-sticky-slot {display:none!important}';
        root.append(style);
        const list = root.querySelector('.select2-results__options');
        root.inlineFixture = installGlobalScrollOcclusion(list, {
            externalStickySlot: false, onUpdate: sample => { root.inlineSample = sample; },
        });
        root.inlineFixture.refresh();
    }, role);
}

async function disposeInlineFixture(cdp, role) {
    return cdp.evalFn(role => {
        const root = document.querySelector('.select2-dropdown[data-wbo-instance-role="' + role + '"]');
        root.inlineFixture.dispose();
        return root.inlineSample;
    }, role);
}

test('global sticky titles do not paint over the next title on paper or glass', async (t) => {
    const fixture = {
        ...seed, selected_world_info: [books[0]],
        pluginSettings: { ...seed.pluginSettings, pinnedBooks: [books[0]],
            dropdownCollapsed: { __active_globals__: true, __pinned__: true } },
    };
    await withHost({ ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 3 }, async (cdp) => {
        const runtime = await assertLoadedSources(cdp);
        const reports = [];
        for (const { role, edge, open, close } of [
            { role: 'primaryGlobal', edge: pinkDrawerCss, open: openGlobal, close: closePrimaryGlobal },
            { role: 'select2Clone', edge: daylightCss, open: (cdp) => openCloneGlobal(cdp, true), close: closeCloneGlobal },
        ]) {
            await cdp.evalFn(() => document.getElementById('wbo-global-sticky-handoff-fixture')?.remove());
            await installCss(cdp, 'wbo-global-sticky-handoff-fixture', edge);
            await open(cdp);
            await cdp.clickSelector(`.select2-dropdown[data-wbo-instance-role="${role}"] .wbo-dd-pill[data-wbo-pill="__all__"]`);
            await enableInlineFixture(cdp, role);
            const state = await cdp.evalFn((role) => {
                const root = document.querySelector(`.select2-dropdown[data-wbo-instance-role="${role}"]`);
                const list = root.querySelector('.select2-results__options');
                list.style.setProperty('height', '60px', 'important');
                list.style.setProperty('max-height', '60px', 'important');
                list.style.setProperty('overflow-y', 'auto', 'important');
                const global = list.querySelector('[data-wbo-dd-group="__active_globals__"]');
                const favorite = list.querySelector('[data-wbo-dd-group="__pinned__"]');
                const marker = document.createElement('span');
                marker.style.cssText = 'position:absolute;left:150px;top:0;width:45px;height:100%;background:rgb(255,0,255);pointer-events:none';
                global.append(marker);
                return { startsAt: list.scrollTop, distance: favorite.getBoundingClientRect().top - global.getBoundingClientRect().top,
                    scrollRange: list.scrollHeight - list.clientHeight,
                    clientHeight: list.clientHeight, children: list.children.length,
                    heads: [...list.querySelectorAll('li.wbo-global-group-head')].map((head) => head.dataset.wboDdGroup),
                    shell: getComputedStyle(root).backgroundColor, image: getComputedStyle(root, '::before').backgroundImage,
                    backdrop: getComputedStyle(root).backdropFilter };
            }, role);
            assert.equal(state.startsAt, 0);
            assert.ok(state.distance >= 20, JSON.stringify(state));
            if (role === 'primaryGlobal') assert.notEqual(state.image, 'none');
            else assert.equal(state.backdrop, await shellBlur(cdp, 30));
            const sample = async (scroll) => {
                const layout = await cdp.evalFn(async (role, scroll) => {
                    const root = document.querySelector(`.select2-dropdown[data-wbo-instance-role="${role}"]`);
                    const list = root.querySelector('.select2-results__options');
                    const global = list.querySelector('[data-wbo-dd-group="__active_globals__"]');
                    const favorite = list.querySelector('[data-wbo-dd-group="__pinned__"]');
                    list.scrollTop = scroll;
                    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
                    const first = global.getBoundingClientRect();
                    const next = favorite.getBoundingClientRect();
                    const band = Math.max(first.top, next.top);
                    const overlap = Math.min(first.bottom, next.bottom) - band;
                    return { scrollTop: list.scrollTop, overlap, clip: getComputedStyle(global).clipPath,
                        hit: document.elementFromPoint(first.left + 170, band + 4)?.closest('[data-wbo-dd-group]')?.dataset.wboDdGroup,
                        rect: { x: first.left + 153, y: (overlap > 6 ? band : first.top) + 3,
                            width: 21, height: overlap > 6 ? overlap - 6 : 6 } };
                }, role, scroll);
                const pixels = await pixelsInRect(cdp, layout.rect);
                return { ...layout, marker: pixels.commonPixels.find(({ rgb }) => rgb === '255,0,255')?.count || 0 };
            };
            const unscrolled = await sample(0);
            const partial = await sample(Math.round(state.distance * 0.65));
            const stuck = await sample(Math.ceil(state.distance));
            const restored = await sample(0);
            reports.push({ role, state, unscrolled, partial, stuck, restored });
            t.diagnostic(JSON.stringify(reports.at(-1)));
            assert.ok(unscrolled.marker > 0 && restored.marker > 0, 'the lead title remains visible in its own row');
            assert.ok(partial.overlap > 6 && stuck.overlap >= 20, 'the scroll path must produce partial and full title overlap');
            assert.equal(partial.marker, 0, role + ' leaks the earlier heading during handoff');
            assert.equal(stuck.marker, 0, role + ' leaks the earlier heading when the next heading sticks');
            assert.equal(stuck.hit, '__pinned__');
            const fold = await cdp.evalFn(async (role, scroll) => {
                const root = document.querySelector(`.select2-dropdown[data-wbo-instance-role="${role}"]`);
                const list = root.querySelector('.select2-results__options');
                list.scrollTop = scroll;
                await new Promise((done) => requestAnimationFrame(done));
                const heading = list.querySelector('[data-wbo-dd-group="__pinned__"]');
                const before = heading.getAttribute('aria-expanded');
                const rect = heading.getBoundingClientRect();
                document.elementFromPoint(rect.left + 23, rect.top + 10)?.click();
                return { before, after: list.querySelector('[data-wbo-dd-group="__pinned__"]')?.getAttribute('aria-expanded') };
            }, role, stuck.scrollTop);
            assert.ok(['true', 'false'].includes(fold.before));
            assert.equal(fold.after, String(fold.before === 'false'), 'the front heading remains clickable at the sticky edge');
            const diagnostic = await disposeInlineFixture(cdp, role);
            await close(cdp);
            assert.ok(diagnostic?.clippedTitles >= 1 && diagnostic.largestCut >= 18, JSON.stringify(diagnostic));
        }
        t.diagnostic(JSON.stringify({ runtime, reports }));
    }, fixture);
});

test('global sticky titles mask the book rows scrolling underneath on paper and glass', async (t) => {
    await withHost({ ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 3 }, async (cdp) => {
        const runtime = await assertLoadedSources(cdp);
        const reports = [];
        for (const { role, css, open, close } of [
            { role: 'primaryGlobal', css: pinkDrawerCss, open: openGlobal, close: closePrimaryGlobal },
            { role: 'select2Clone', css: daylightCss, open: openCloneGlobal, close: closeCloneGlobal },
        ]) {
            await cdp.evalFn(() => document.getElementById('wbo-global-book-occlusion-fixture')?.remove());
            await installCss(cdp, 'wbo-global-book-occlusion-fixture', css);
            await open(cdp);
            const selector = `.select2-dropdown[data-wbo-instance-role="${role}"]`;
            await cdp.clickSelector(selector + ' .wbo-dd-pill[data-wbo-pill="__all__"]');
            await checkExternalSlot(cdp, role);
            await enableInlineFixture(cdp, role);
            const geometry = await cdp.evalFn(async (selector) => {
                const root = document.querySelector(selector);
                const list = root.querySelector('.select2-results__options');
                const head = list.querySelector('[data-wbo-dd-group="r275-group-0"]');
                const row = head.nextElementSibling;
                if (!row.matches('li.select2-results__option') || !row.getClientRects().length) throw new Error('visible book row required');
                row.style.position = 'relative';
                for (const [x, ink] of [[8, '#00ff00'], [68, '#ff00ff'], [130, '#00ffff']]) {
                    const tag = document.createElement('span');
                    tag.style.cssText = `position:absolute;left:${x}px;top:0;bottom:0;width:24px;background:${ink};pointer-events:none;`;
                    row.append(tag);
                }
                const initialShell = getComputedStyle(root, '::before').backgroundImage;
                const top = list.getBoundingClientRect().top;
                const lead = head.getBoundingClientRect();
                const scroll = Math.round(list.scrollTop + lead.top - top + 14);
                list.scrollTop = scroll;
                await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
                const headRect = head.getBoundingClientRect();
                const rowRect = row.getBoundingClientRect();
                const overlap = Math.min(headRect.bottom, rowRect.bottom) - Math.max(headRect.top, rowRect.top);
                return { geometry: { scroll, scrollTop: list.scrollTop, overlap, rowHeight: rowRect.height,
                    listTop: list.getBoundingClientRect().top, headTop: headRect.top, rowTop: rowRect.top,
                    currentClips: list._wboGlobalTitleOcclusion,
                    exposedRowHit: document.elementFromPoint(rowRect.left + 55, headRect.bottom + 4)
                        ?.closest('li.select2-results__option') === row,
                    rowClip: getComputedStyle(row).clipPath, shell: initialShell, backdrop: getComputedStyle(root).backdropFilter },
                    covered: { x: rowRect.left + 7, y: headRect.bottom - 8, width: 150, height: 5 },
                    exposed: { x: rowRect.left + 7, y: headRect.bottom + 3, width: 150, height: 5 } };
            }, selector);
            const report = { role, ...geometry.geometry };
            assert.equal(report.scrollTop, report.scroll);
            assert.ok(report.overlap >= 8 && report.overlap + 8 < report.rowHeight, JSON.stringify(report));
            if (role === 'primaryGlobal') assert.notEqual(report.shell, 'none');
            else assert.equal(report.backdrop, await shellBlur(cdp, 30));
            const markers = (pixels) => Object.fromEntries(['0,255,0', '255,0,255', '0,255,255']
                .map((color) => [color, pixels.commonPixels.find(({ rgb }) => rgb === color)?.count || 0]));
            const covered = markers(await pixelsInRect(cdp, geometry.covered));
            const exposed = markers(await pixelsInRect(cdp, geometry.exposed));
            assert.ok(Object.values(exposed).every((count) => count > 0), JSON.stringify({ role, exposed }));
            reports.push({ ...report, covered, exposed });
            t.diagnostic(JSON.stringify(reports.at(-1)));
            const restored = await cdp.evalFn(async (selector) => {
                const list = document.querySelector(selector + ' .select2-results__options');
                const row = list.querySelector('[data-wbo-dd-group="r275-group-0"]').nextElementSibling;
                list.scrollTop = 0;
                await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
                return { scrollTop: list.scrollTop, clip: getComputedStyle(row).clipPath };
            }, selector);
            assert.deepEqual(restored, { scrollTop: 0, clip: 'none' });
            const diagnostic = await disposeInlineFixture(cdp, role);
            await close(cdp);
            assert.ok(diagnostic?.clippedRows >= 1 && diagnostic.maxRowClip >= report.overlap, JSON.stringify(diagnostic));
        }
        for (const report of reports) {
            assert.ok(Object.values(report.covered).every((count) => count === 0), JSON.stringify(report));
            assert.ok(report.exposedRowHit, JSON.stringify(report));
        }
        t.diagnostic(JSON.stringify({ runtime, reports }));
    });
});

test('275 pink drawer material: primary and cloned global popovers inherit the real host texture', async (t) => {
    await withHost({ ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 3 }, async (cdp) => {
        const runtime = await assertLoadedSources(cdp);
        const tick = await installMaterialClock(cdp);
        await installCss(cdp, 'r275-pink-drawer-fixture', pinkDrawerCss);
        const hostImage = await cdp.evalFn(() => getComputedStyle(document.getElementById('WorldInfo')).backgroundImage);
        assert.notEqual(hostImage, 'none', 'the real drawer-content fixture must provide the local paper texture');
        const reports = [];
        const checkGlobal = async (role) => {
            const state = await readSurface(cdp, role);
            const rootSelector = '.select2-dropdown[data-wbo-instance-role="' + role + '"]';
            const rootTexture = await textureVariation(cdp, rootSelector, 'r275-root-texture-' + role,
                { x: 34, y: 42, width: 56, height: 42 });
            const barTexture = await textureVariation(cdp, rootSelector + ' .wbo-global-dd-bar', 'r275-bar-texture-' + role,
                { x: 4, y: 3, width: 60, height: 26 });
            const headTexture = await textureVariation(cdp, rootSelector + ' .wbo-dd-group-head', 'r275-head-texture-' + role,
                { x: 4, y: 2, width: 60, height: 24 });
            assert.ok(state.root && state.head && state.bar, role + ' global surface is incomplete ' + JSON.stringify(state));
            assert.equal(state.texture, hostImage, role + ' shell did not sample the host drawer texture ' + JSON.stringify(state));
            assert.ok(rootTexture.uniqueColors > 1 && rootTexture.channelRange > 12, role + ' root pixels do not show the drawer texture ' + JSON.stringify(rootTexture));
            assert.ok(barTexture.uniqueColors > 1 && barTexture.channelRange >= 12, role + ' toolbar pixels do not show the drawer texture ' + JSON.stringify(barTexture));
            assert.ok(headTexture.uniqueColors > 1 && headTexture.channelRange >= 12, role + ' heading pixels do not show the drawer texture ' + JSON.stringify(headTexture));
            assert.equal(state.head.color, 'rgb(99, 66, 54)', role + ' host foreground should remain readable ' + JSON.stringify(state));
            const foreground = state.head.textFillColor === 'none' ? state.head.color : state.head.textFillColor;
            const headContrast = Math.min(...headTexture.commonPixels.map(({ rgb }) => contrastRatio(foreground, 'rgb(' + rgb.replaceAll(',', ', ') + ')')));
            assert.ok(headContrast >= 4.5, role + ' heading text must remain readable over the sampled paper pixels ' + JSON.stringify({ foreground, headTexture, headContrast }));
            reports.push({ role, state, rootTexture, barTexture, headTexture, headContrast });
        };
        await openGlobal(cdp);
        await cdp.evalFn(() => {
            const root = document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"]');
            document.getElementById('WorldInfo')?.append(root);
            root?._wboRefreshSurface?.();
        });
        await checkGlobal('primaryGlobal');
        const switchedHostImage = await cdp.evalFn((styleId, nextImage) => {
            const sheet = document.getElementById(styleId)?.sheet;
            const drawerRule = [...(sheet?.cssRules || [])].find((rule) => rule.selectorText === '.drawer-content');
            if (!drawerRule) throw new Error('pink drawer fixture rule missing');
            drawerRule.style.setProperty('background-image', nextImage, 'important');
            return getComputedStyle(document.getElementById('WorldInfo')).backgroundImage;
        }, 'r275-pink-drawer-fixture', alternatePaperTexture);
        await tick();
        let hotState = await readSurface(cdp, 'primaryGlobal');
        assert.equal(hotState.texture, switchedHostImage);
        assert.equal(hotState?.shellImage?.image, switchedHostImage,
            'open drawer-mounted global dropdown must refresh from the host after CSSOM changes, not reuse its own painted shell ' + JSON.stringify(hotState));
        const hotTexture = await textureVariation(cdp, '.select2-dropdown[data-wbo-instance-role="primaryGlobal"]',
            'r275-hot-drawer-texture', { x: 34, y: 42, width: 56, height: 42 });
        assert.ok(hotTexture.uniqueColors > 1 && hotTexture.channelRange > 12,
            'CSSOM-switched host texture must reach the open dropdown pixels ' + JSON.stringify(hotTexture));
        const hotPixelDelta = Math.max(...hotTexture.average.map((value, index) => Math.abs(value - reports[0].rootTexture.average[index])));
        assert.ok(hotPixelDelta >= 20, 'CSSOM hot switch must change actual open-dropdown pixels ' + JSON.stringify({ hotTexture, initial: reports[0].rootTexture, hotPixelDelta }));
        const returnedHostImage = await cdp.evalFn((styleId, originalImage) => {
            const sheet = document.getElementById(styleId)?.sheet;
            const drawerRule = [...(sheet?.cssRules || [])].find((rule) => rule.selectorText === '.drawer-content');
            drawerRule?.style.setProperty('background-image', originalImage, 'important');
            return getComputedStyle(document.getElementById('WorldInfo')).backgroundImage;
        }, 'r275-pink-drawer-fixture', hostImage);
        await tick();
        hotState = await readSurface(cdp, 'primaryGlobal');
        assert.equal(hotState.texture, returnedHostImage);
        assert.equal(hotState?.shellImage?.image, returnedHostImage,
            'open dropdown must restore the original host texture when the theme returns ' + JSON.stringify(hotState));
        const restoredTexture = await textureVariation(cdp, '.select2-dropdown[data-wbo-instance-role="primaryGlobal"]',
            'r275-restored-drawer-texture', { x: 34, y: 42, width: 56, height: 42 });
        const restoredPixelDelta = Math.max(...restoredTexture.average.map((value, index) => Math.abs(value - reports[0].rootTexture.average[index])));
        assert.ok(restoredPixelDelta <= 2, 'switching the host back must restore actual dropdown pixels ' + JSON.stringify({ restoredTexture, initial: reports[0].rootTexture, restoredPixelDelta }));
        reports.push({ role: 'primaryGlobal-cssom-hot-switch', switchedHostImage, returnedHostImage, shellImage: hotState.shellImage,
            hotTexture, hotPixelDelta, restoredTexture, restoredPixelDelta });
        const explicitSurface = await cdp.evalFn((styleId, texture) => {
            const sheet = document.getElementById(styleId)?.sheet;
            if (!sheet) throw new Error('pink drawer stylesheet missing');
            const index = sheet.insertRule('.select2-dropdown{color:rgb(20,60,110)!important;background-color:#dfeeff!important;background-image:'
                + texture + '!important;background-size:32px 32px!important}', sheet.cssRules.length);
            const root = document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"]');
            root?._wboRefreshSurface?.();
            return { index, hostImage: getComputedStyle(document.getElementById('WorldInfo')).backgroundImage,
                dropdown: { color: getComputedStyle(root).color, background: getComputedStyle(root).backgroundColor,
                    image: getComputedStyle(root).backgroundImage } };
        }, 'r275-pink-drawer-fixture', paperTexture);
        const explicitState = await readSurface(cdp, 'primaryGlobal');
        assert.equal(explicitState.shellBaseVar, 'rgb(223, 238, 255)',
            'an explicit Select2 base color must stay independent when it reuses the drawer image ' + JSON.stringify({ explicitSurface, explicitState }));
        assert.equal(explicitState.shellInkVar, 'rgb(20, 60, 110)',
            'an explicit Select2 foreground must stay independent when its image matches the drawer ' + JSON.stringify({ explicitSurface, explicitState }));
        reports.push({ role: 'explicit-select2-same-image', explicitSurface,
            shellBaseVar: explicitState.shellBaseVar, shellInkVar: explicitState.shellInkVar, shellImage: explicitState.shellImage });
        await cdp.evalFn((styleId, index) => {
            document.getElementById(styleId)?.sheet?.deleteRule(index);
            document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"]')?._wboRefreshSurface?.();
        }, 'r275-pink-drawer-fixture', explicitSurface.index);
        await closePrimaryGlobal(cdp);
        await openCloneGlobal(cdp);
        await checkGlobal('select2Clone');
        await closeCloneGlobal(cdp);
        await openOrdinary(cdp);
        const ordinary = await readSurface(cdp, 'ordinary');
        const ordinaryHead = await textureVariation(cdp, '.wbo-mp-popover .wbo-mp-sec-head:not(.is-static)',
            'r275-ordinary-head', { x: 8, y: 2, width: 70, height: 24 });
        assert.match(ordinary.head.background, /^rgb\(/);
        const ordinaryTexture = await textureVariation(cdp, '.wbo-mp-popover',
            'r275-ordinary-texture', { x: 8, y: 2, width: 70, height: 24 });
        assert.equal(ordinary.texture, hostImage, 'ordinary picker is the local texture control ' + JSON.stringify(ordinary));
        assert.ok(ordinaryTexture.uniqueColors > 1 && ordinaryTexture.channelRange > 12,
            'ordinary control must continue to show its host texture ' + JSON.stringify(ordinaryTexture));
        const ordinaryContrast = Math.min(...[...ordinaryTexture.commonPixels, ...ordinaryHead.commonPixels].map(({ rgb }) =>
            contrastRatio(ordinary.head.textFillColor === 'none' ? ordinary.head.color : ordinary.head.textFillColor,
                'rgb(' + rgb.replaceAll(',', ', ') + ')')));
        assert.ok(ordinaryContrast >= 4.5, 'ordinary heading text must remain readable over sampled host pixels ' + JSON.stringify({ ordinary, ordinaryTexture, ordinaryContrast }));
        t.diagnostic(JSON.stringify({ runtime, hostImage, reports, ordinary, ordinaryTexture, ordinaryContrast }));
        await closeOrdinary(cdp);
    });
});

test('R14 global frames and external menu stay readable under body and dialog', async () => {
    await withHost(VIEWPORTS.desktop, async cdp => {
        await installCss(cdp, 'r14-host-input', `
            :is(#WorldInfo, body) :is(input,textarea).select2-search__field,
            :is(#WorldInfo, body) input.wbo-global-search {
                border: 1px solid currentColor !important;
                background-image: linear-gradient(black, transparent) !important;
                box-shadow: inset 0 0 2px red !important;
            }
            body button span { -webkit-text-fill-color: white !important; }
        `);
        await openGlobal(cdp);
        const fields = await cdp.evalFn(() => {
            const frames = [];
            const search = document.querySelector('input.wbo-global-search');
            const shell = search.parentElement;
            const selection = document.querySelector('#WIMultiSelector .select2-selection');
            const inline = document.createElement('span');
            inline.className = 'select2-search--inline';
            selection.append(inline);
            for (const type of ['input', 'textarea']) {
                const field = document.createElement(type);
                field.className = 'select2-search__field';
                inline.append(field);
                const style = getComputedStyle(field);
                frames.push([style.borderTopWidth, style.boxShadow, style.backgroundImage]);
            }
            inline.remove();
            for (const parent of [document.body, document.getElementById('WorldInfo')]) {
                parent.append(shell);
                const style = getComputedStyle(search);
                frames.push([style.borderTopWidth, style.boxShadow, style.backgroundImage,
                    getComputedStyle(search, '::before').content, search.style.backdropFilter]);
            }
            shell.remove();
            return frames;
        });
        assert.deepEqual(fields, [['0px', 'none', 'none'], ['0px', 'none', 'none'],
            ['1px', 'none', 'none', 'none', ''], ['1px', 'none', 'none', 'none', '']]);
        await closePrimaryGlobal(cdp);
        const states = await cdp.evalFn(async () => {
            const path = '/scripts/extensions/third-party/worldbook-organizer/src/';
            const settings = (await import(path + 'host.js')).getSettings();
            const nf = await import(path + 'native-filter.js');
            await (await import(path + 'liquid-styles.js')).syncLiquidStyleSheets(true);
            const dialog = document.createElement('dialog');
            document.body.append(dialog);
            dialog.showModal();
            const result = [];
            for (const uiStyle of ['classic', 'liquid']) for (const themeMode of ['light', 'dark']) {
                Object.assign(settings, { uiStyle, themeMode, dropdownGroupFilterMode: 'external',
                    themePalette: 'classic', outsideDropdownFollowHostTheme: false });
                nf.applyAllNativeWorldFilters(nf._latestClassification, settings);
                document.getElementById('wbo-ext-global-group-trigger').click();
                const menu = document.querySelector('.wbo-ext-group-popover');
                menu.classList.toggle('wbo-ui-liquid', uiStyle === 'liquid');
                for (const parent of [document.body, dialog]) {
                    parent.append(menu);
                    const active = menu.querySelector('[aria-selected="true"]');
                    const bar = getComputedStyle(active).boxShadow;
                    const ink = getComputedStyle(active).color;
                    const fills = [...active.querySelectorAll('span')].map(el => getComputedStyle(el).webkitTextFillColor);
                    document.body.classList.add('no-blur');
                    const solid = getComputedStyle(menu).backgroundColor;
                    document.body.classList.remove('no-blur');
                    result.push({ ink, fills, bar, solid });
                }
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            }
            dialog.remove();
            return result;
        });
        assert.equal(states.length, 8);
        for (const state of states) {
            assert.match(state.bar, /3px 0px 0px 0px inset/);
            assert.equal(state.fills.length, 2);
            assert.ok(state.fills.every(color => color === state.ink));
            assert.ok(contrastRatio(state.ink, state.solid) >= 4.5, JSON.stringify(state));
        }
        assert.deepEqual(cdp.getErrors().consoleErrors, []);
    });
});

test('R24-36 and R24-39 high-specificity dark glass host theme keeps dark detection and panel font isolation', async () => {
    await withHost(VIEWPORTS.desktop, async cdp => {
        await installCss(cdp, 'r24-w0hot-host-theme', `
            :root {
                --SmartThemeBlurTintColor: rgba(255, 255, 255, 0.92) !important;
                --SmartThemeBodyColor: rgb(34, 34, 34) !important;
            }
            html, body { background: transparent !important; color: rgb(34, 34, 34) !important; }
            #WorldInfo, .drawer-content {
                background-color: #1212172e !important;
                color: #fffffffb !important;
            }
            html body :is(body, p, span, div, a, li, td, th, label, button, input, select, textarea, h1, h2, h3, h4, h5, h6, strong, em, b, small, summary, legend, .drawer-content span:not(.fa):not(.fa-solid):not(.fa-regular):not(.fa-brands):not(.fas):not(.far):not(.fab)) {
                font-family: "HostHijackFont", cursive !important;
            }
        `);
        const probe = await cdp.evalFn(async () => {
            const path = '/scripts/extensions/third-party/worldbook-organizer/src/';
            const win = await import(path + 'panel-window.js');
            const egHost = await import(path + 'entry-groups/host.js');
            const bar = await import(path + 'native-filter/bar-mount.js');
            const host = document.getElementById('WorldInfo');
            const hostStyle = getComputedStyle(host);
            const modal = document.createElement('div');
            modal.className = 'wbo-modal wbo-manager-modal';
            modal.dataset.wboMainPanelFont = 'system';
            modal.innerHTML = '<h5>H5</h5><table><tr><th>TH</th><td>TD</td></tr></table><label>LBL</label><code class="is-mono"><span>mono</span></code><i class="fa-solid fa-star" style="font-family: FontAwesomeMock"></i>';
            document.body.append(modal);
            const fav = document.createElement('div');
            fav.className = 'wbo-acc-fav-popover wbo-theme-scope';
            fav.dataset.wboMainPanelFont = 'system';
            fav.innerHTML = '<button type="button"><span>Fav</span></button>';
            document.body.append(fav);
            const hostSpan = document.createElement('span');
            hostSpan.textContent = 'Host';
            host.append(hostSpan);
            const out = {
                themeClass: win.detectHostThemeClass(),
                scheme: egHost.detectHostColorScheme(),
                shellLum: bar.luminance(bar.opaqueShellPaint([18, 18, 23, 0.18], hostStyle)),
                modalFont: getComputedStyle(modal).fontFamily,
                h5Font: getComputedStyle(modal.querySelector('h5')).fontFamily,
                tdFont: getComputedStyle(modal.querySelector('td')).fontFamily,
                favSpanFont: getComputedStyle(fav.querySelector('span')).fontFamily,
                monoFont: getComputedStyle(modal.querySelector('code span')).fontFamily,
                faFont: getComputedStyle(modal.querySelector('.fa-solid')).fontFamily,
                hostSpanFont: getComputedStyle(hostSpan).fontFamily,
            };
            modal.remove();
            fav.remove();
            hostSpan.remove();
            return out;
        });
        assert.equal(probe.themeClass, 'wbo-theme-dark');
        assert.equal(probe.scheme, 'dark');
        assert.ok(probe.shellLum < 0.179, JSON.stringify(probe));
        for (const key of ['modalFont', 'h5Font', 'tdFont', 'favSpanFont']) {
            assert.match(probe[key], /system-ui/, `${key}: ${probe[key]}`);
            assert.doesNotMatch(probe[key], /HostHijackFont/, `${key}: ${probe[key]}`);
        }
        assert.doesNotMatch(probe.monoFont, /system-ui/);
        assert.match(probe.faFont, /FontAwesomeMock/);
        assert.match(probe.hostSpanFont, /HostHijackFont/);
    });
});
