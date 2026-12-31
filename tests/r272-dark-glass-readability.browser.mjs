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
const singleGlobalSeed = createDefaultSeed({
    characters: [],
    selected_world_info: [books[0]],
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
const waterGroups = Array.from({ length: 8 }, (_, index) => ({ id: `texture-${index + 1}`, name: `山水纹理分组${index + 1}` }));
const waterInkSeed = createDefaultSeed({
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
        groups: waterGroups,
        assignments: Object.fromEntries(books.map((name, index) => [name, waterGroups[index % waterGroups.length].id])),
    },
});

test('272 mobile ordinary one-global bare block follows translucent host material', async (t) => {
    assert.equal(manifest.version, expectedVersion, 'the test target version must match the fixed plugin snapshot');
    await withHost(async (cdp) => {
        const runtime = await assertLoadedSource(cdp);
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = '272-one-global-bare-material-semantics';
            style.textContent = [
                ':root { --SmartThemeBodyColor:rgba(255,255,255,.76)!important; --SmartThemeBlurTintColor:rgba(255,255,255,.76)!important; --r272-page-underlay:#182537; }',
                'html,body { background:transparent!important; }',
                'body { position:relative!important; isolation:isolate!important; }',
                'body::before { content:""; position:fixed; inset:0; z-index:1; pointer-events:none; background:var(--r272-page-underlay)!important; }',
                '#WorldInfo { color:rgb(42,46,52)!important; background-color:rgba(255,255,255,.76)!important; background-image:none!important; backdrop-filter:blur(20px)!important; -webkit-backdrop-filter:blur(20px)!important; }',
                '.select2-dropdown { color:rgb(42,46,52)!important; background-color:rgba(255,255,255,.76)!important; background-image:none!important; backdrop-filter:blur(20px)!important; -webkit-backdrop-filter:blur(20px)!important; }',
                '.select2-results__options,.select2-results__option,.select2-results .select2-results__option--selectable { background-color:transparent!important; background-image:none!important; }',
            ].join('\n');
            document.head.append(style);
            const host = document.getElementById('WorldInfo');
            for (const property of ['background', 'background-color', 'color', 'backdrop-filter', '-webkit-backdrop-filter']) host?.style.removeProperty(property);
        });
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-mp-popover #wbo-mp-list .wbo-mp-bare-sec .wbo-mp-row')));
        await new Promise((resolve) => setTimeout(resolve, 100));
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 420, y: 20 });
        await new Promise((resolve) => setTimeout(resolve, 60));
        const setup = await cdp.evalFn(() => {
            const list = document.querySelector('.wbo-mp-popover #wbo-mp-list');
            const bare = list?.querySelector(':scope > .wbo-mp-bare-sec');
            const bareRow = bare?.querySelector('.wbo-mp-row');
            const normalRow = list?.querySelector('.wbo-mp-sec:not(.wbo-mp-bare-sec) .wbo-mp-row');
            if (!list || !bare || !bareRow || !normalRow) return null;
            const rect = (node) => {
                const value = node.getBoundingClientRect();
                return { x: value.x, y: value.y, width: value.width, height: value.height };
            };
            const patchFor = (row) => {
                const rowRect = row.getBoundingClientRect();
                const title = row.querySelector('.wbo-mp-row-title');
                const actions = row.querySelector('.wbo-mp-row-actions');
                const textRange = document.createRange();
                if (title) textRange.selectNodeContents(title);
                const textRect = title ? textRange.getBoundingClientRect() : rowRect;
                const actionsRect = actions?.getBoundingClientRect() || rowRect;
                const left = Math.max(rowRect.left + 8, textRect.right + 6);
                const right = Math.min(rowRect.right - 8, actionsRect.left - 6);
                const x = right - left >= 8 ? (left + right - 8) / 2 : rowRect.left + 8;
                return { x, y: rowRect.top + rowRect.height / 2 - 4, width: 8, height: 8 };
            };
            const bareRect = rect(bareRow), normalRect = rect(normalRow);
            const paint = (node) => {
                const value = getComputedStyle(node);
                return {
                    backgroundColor: value.backgroundColor,
                    backgroundImage: value.backgroundImage,
                    backdropFilter: value.backdropFilter,
                    color: value.color,
                    hovered: node.matches(':hover'),
                };
            };
            const badges = [...bareRow.querySelectorAll('[data-wbo-global-badge]')].map((node) => node.textContent.trim());
            return {
                bareCount: bare.querySelectorAll('.wbo-mp-row').length,
                globalSectionCount: list.querySelectorAll('[data-mp-globals-sec]').length,
                popoverPaint: paint(list.closest('.wbo-mp-popover')),
                listPaint: paint(list),
                barePaint: paint(bare),
                bareRowPaint: paint(bareRow),
                normalSectionPaint: paint(normalRow.closest('.wbo-mp-sec')),
                normalRowPaint: paint(normalRow),
                hostPaint: paint(document.getElementById('WorldInfo')),
                bareRect,
                normalRect,
                globalBadges: badges,
                barePatch: patchFor(bareRow),
                normalPatch: patchFor(normalRow),
            };
        });
        assert.ok(setup, 'one globally enabled book must render in the bare top block beside normal grouped rows');
        const darkBare = await samplePixels(cdp, setup.barePatch);
        const darkNormal = await samplePixels(cdp, setup.normalPatch);
        await cdp.evalFn(() => document.documentElement.style.setProperty('--r272-page-underlay', '#e9ddc7'));
        await new Promise((resolve) => setTimeout(resolve, 120));
        const warmBare = await samplePixels(cdp, setup.barePatch);
        const warmNormal = await samplePixels(cdp, setup.normalPatch);
        const shift = (before, after) => after.average.map((value, index) => value - before.average[index]);
        const bareShift = shift(darkBare, warmBare), normalShift = shift(darkNormal, warmNormal);
        const magnitude = (values) => Math.hypot(...values);
        t.diagnostic(JSON.stringify({ runtime, setup, darkBare, warmBare, darkNormal, warmNormal, bareShift, normalShift }));
        assert.equal(setup.bareCount, 1, JSON.stringify(setup));
        assert.equal(setup.globalSectionCount, 0, JSON.stringify(setup));
        assert.deepEqual(setup.globalBadges, ['已全局'], JSON.stringify(setup));
        assert.equal(cssRgb(setup.barePaint.backgroundColor)?.a, 0,
            'the one-book bare block must not paint its own solid material: ' + JSON.stringify(setup));
        assert.equal(setup.bareRowPaint.hovered, false, 'the bare row sample must not be hover-painted: ' + JSON.stringify(setup));
        assert.equal(setup.normalRowPaint.hovered, false, 'the control row sample must not be hover-painted: ' + JSON.stringify(setup));
        assert.ok(magnitude(normalShift) >= 8, 'the normal row control must expose the changed page material: ' + JSON.stringify({ setup, darkNormal, warmNormal }));
        assert.ok(magnitude(bareShift) >= 8 && bareShift.every((channel) => channel > 0),
            'the one-book global top block must expose the changed host material instead of painting a solid white stripe: '
                + JSON.stringify({ setup, darkBare, warmBare, bareShift }));
    }, singleGlobalSeed);
});

test('272 mobile fixed host texture stays aligned on collapsed and expanded pills', async (t) => {
    assert.equal(manifest.version, expectedVersion, 'the test target version must match the fixed plugin snapshot');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="440" height="860" viewBox="0 0 440 860">'
        + '<rect width="220" height="430" fill="#12457a"/><rect x="220" width="220" height="430" fill="#e5b33e"/>'
        + '<rect y="430" width="220" height="430" fill="#b6203c"/><rect x="220" y="430" width="220" height="430" fill="#22835d"/>'
        + '</svg>';
    const texture = `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
    await withHost(async (cdp) => {
        const runtime = await assertLoadedSource(cdp);
        await cdp.evalFn((image) => {
            const style = document.createElement('style');
            style.id = '272-fixed-host-texture-semantics';
            style.textContent = `
                :root { --SmartThemeBodyColor: rgb(34,34,34) !important; --SmartThemeBlurTintColor: transparent !important; }
                html, body { background: transparent !important; }
                #WorldInfo {
                    color: rgb(34,34,34) !important; background-color: transparent !important;
                    background-image: ${image} !important; background-size: cover !important;
                    background-repeat: no-repeat !important; background-position: center center !important;
                    background-attachment: fixed !important; backdrop-filter: none !important;
                }
                .select2-dropdown { color: rgb(34,34,34) !important; background: transparent !important; backdrop-filter: none !important; }
                .select2-results__options, .select2-results__option,
                .select2-results .select2-results__option--selectable { background: transparent !important; }
            `;
            document.head.append(style);
            const host = document.getElementById('WorldInfo');
            for (const property of ['background', 'background-color', 'background-image', 'background-size', 'background-repeat', 'background-position', 'background-attachment', 'backdrop-filter', 'color']) {
                host?.style.removeProperty(property);
            }
        }, texture);
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => {
            const pills = document.getElementById('wbo-mp-pills');
            const track = pills;
            return track?.scrollWidth > track?.clientWidth && pills.querySelector('[data-mp-pill="__all__"]');
        });
        await new Promise((resolve) => setTimeout(resolve, 180));
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 420, y: 20 });

        const readPills = async (phase) => cdp.evalFn((phaseName) => {
            const popover = document.querySelector('.wbo-mp-popover[data-wbo-palette="host"]');
            const pills = document.getElementById('wbo-mp-pills');
            const all = pills?.querySelector('[data-mp-pill="__all__"]');
            const styleOf = (element) => {
                const style = getComputedStyle(element);
                const rect = element.getBoundingClientRect();
                const label = element.querySelector('span:not(.wbo-pill-dot)') || element;
                const range = document.createRange();
                range.selectNodeContents(label);
                const text = range.getBoundingClientRect();
                const patchX = text.width && text.right + 2 + 6 <= rect.right - 2 ? text.right + 2 : rect.left + 4;
                return {
                    id: element.dataset.mpPill,
                    shadow: style.boxShadow,
                    active: element.classList.contains('is-active'),
                    position: style.position,
                    backgroundColor: style.backgroundColor,
                    backgroundImagePresent: style.backgroundImage !== 'none',
                    backgroundAttachment: style.backgroundAttachment,
                    backgroundSize: style.backgroundSize,
                    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
                    patch: { x: patchX, y: rect.y + rect.height / 2 - 3, width: 6, height: 6 },
                };
            };
            const rootStyle = popover && getComputedStyle(popover);
            const hostStyle = getComputedStyle(document.getElementById('WorldInfo'));
            return {
                phase: phaseName,
                hostAttachment: hostStyle.backgroundAttachment,
                root: rootStyle && {
                    imagePresent: rootStyle.backgroundImage !== 'none',
                    attachment: rootStyle.backgroundAttachment,
                    size: rootStyle.backgroundSize,
                    imageCaptured: popover?._wboDropdownShellImage?.image !== 'none',
                    shellImageAttachment: popover?._wboDropdownShellImage?.attachment || null,
                },
                overflow: (() => {
                    const track = pills;
                    return { scrollWidth: track?.scrollWidth || 0, clientWidth: track?.clientWidth || 0 };
                })(),
                expanded: pills?.classList.contains('is-expanded') || false,
                all: all && styleOf(all),
                pills: [...(pills?.querySelectorAll('.wbo-pill') || [])].map(styleOf),
            };
        }, phase);

        const collapsed = await readPills('collapsed');
        const collapsedPixel = await samplePixels(cdp, collapsed.all.patch);
        const scrolled = await cdp.evalFn(() => {
            const pills = document.getElementById('wbo-mp-pills');
            const all = pills?.querySelector('[data-mp-pill="__all__"]');
            if (!pills || !all) return null;
            const track = pills;
            track.scrollLeft = track.scrollWidth - track.clientWidth;
            const viewport = track.getBoundingClientRect();
            const allRect = all.getBoundingClientRect();
            const others = [...track.querySelectorAll(':scope > .wbo-pill:not([data-mp-pill="__all__"])')]
                .map((pill) => pill.getBoundingClientRect())
                .filter((rect) => rect.right > viewport.left && rect.left < viewport.right)
                .sort((left, right) => left.left - right.left);
            return {
                scrollLeft: track.scrollLeft,
                maxScrollLeft: track.scrollWidth - track.clientWidth,
                railLeft: viewport.left,
                railRight: viewport.right,
                allLeft: allRect.left,
                allRight: allRect.right,
                allAttachment: getComputedStyle(all).backgroundAttachment,
                firstVisibleOtherLeft: others[0]?.left ?? null,
            };
        });
        const scrolledPixel = await samplePixels(cdp, {
            x: scrolled.allLeft + 37,
            y: collapsed.all.rect.y + 11,
            width: 6,
            height: 6,
        });
        await new Promise((resolve) => setTimeout(resolve, 80));
        await cdp.evalFn(() => { const pills = document.getElementById('wbo-mp-pills'); const track = pills; if (track) track.scrollLeft = 0; });
        await cdp.clickSelector('#wbo-mp-expand');
        await waitForCondition(cdp, () => document.getElementById('wbo-mp-pills')?.classList.contains('is-expanded'));
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 420, y: 20 });
        const expanded = await readPills('expanded');
        const expandedPixel = await samplePixels(cdp, expanded.all.patch);
        t.diagnostic(JSON.stringify({ runtime, collapsed, collapsedPixel, scrolled, scrolledPixel, expanded, expandedPixel }));

        assert.equal(collapsed.hostAttachment, 'fixed', JSON.stringify(collapsed));
        assert.equal(collapsed.expanded, false, JSON.stringify(collapsed));
        assert.ok(collapsed.overflow.scrollWidth > collapsed.overflow.clientWidth, JSON.stringify(collapsed));
        assert.equal(collapsed.all.position, 'sticky', JSON.stringify(collapsed));
        assert.ok(scrolled && scrolled.scrollLeft >= scrolled.maxScrollLeft - 2,
            `the pill rail must still reach its right edge: ${JSON.stringify(scrolled)}`);
        assert.ok(Math.abs(scrolled.allLeft - scrolled.railLeft) <= 8,
            `the All pill stays pinned beside the scroll rail during horizontal scroll: ${JSON.stringify(scrolled)}`);
        assert.equal(scrolled.allAttachment, 'fixed', `the pinned All texture keeps its coordinate when scrolling: ${JSON.stringify(scrolled)}`);
        assert.equal(scrolledPixel.mode, collapsedPixel.mode,
            `the pinned All pill must keep the same viewport texture while horizontal scrolling: ${JSON.stringify({ collapsedPixel, scrolled, scrolledPixel })}`);
        assert.equal(collapsed.root?.imageCaptured, true, JSON.stringify(collapsed));
        for (const state of [collapsed, expanded]) {
            assert.equal(state.root?.attachment, 'fixed', `popover shell must use the host's fixed image coordinate: ${JSON.stringify(state)}`);
            assert.equal(state.root?.shellImageAttachment, 'fixed', JSON.stringify(state));
            assert.ok(state.pills.length >= 8, JSON.stringify(state));
            for (const pill of state.pills) {
                assert.ok(pill.backgroundImagePresent, `every pill must show the shared host texture: ${JSON.stringify({ state, pill })}`);
                assert.ok(pill.backgroundAttachment.split(',').every((value) => value.trim() === 'fixed'),
                    `every pill image layer must preserve fixed attachment: ${JSON.stringify({ state, pill })}`);
                if (pill.id === '__all__') {
                    assert.equal(pill, state.pills[0]);
                    assert.equal(cssRgb(pill.backgroundColor)?.a, 1);
                    assert.equal(pill.position, state.expanded ? 'static' : 'sticky');
                    assert.equal(pill.shadow === 'none', state.expanded);
                    continue;
                }
                assert.equal(cssRgb(pill.backgroundColor)?.a, 0,
                    `pill fills must not cover the host texture with a separate opaque surface: ${JSON.stringify({ state, pill })}`);
            }
        }
        assert.equal(expanded.expanded, true, JSON.stringify(expanded));
        assert.equal(expanded.all.position, 'static', JSON.stringify(expanded));
        assert.equal(collapsedPixel.mode, expandedPixel.mode,
            `the All pill's texture patch must stay at the same fixed viewport coordinate through expand/collapse: ${JSON.stringify({ collapsed, collapsedPixel, expanded, expandedPixel })}`);
    }, waterInkSeed);
});

test('272 mobile host-context CSSOM attachment changes refresh the open picker', async (t) => {
    assert.equal(manifest.version, expectedVersion, 'the test target version must match the fixed plugin snapshot');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="20" height="20" fill="#12457a"/><rect x="20" y="20" width="20" height="20" fill="#e5b33e"/><rect x="20" width="20" height="20" fill="#b6203c"/><rect y="20" width="20" height="20" fill="#22835d"/></svg>';
    const texture = `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
    await withHost(async (cdp) => {
        const runtime = await assertLoadedSource(cdp);
        const tick = await installMaterialClock(cdp);
        await cdp.evalFn((image) => {
            const panel = document.getElementById('WorldInfo');
            const context = panel?.matches('.drawer-content') ? panel : panel?.querySelector('.drawer-content') || panel;
            context.classList.add('r272-cssom-context');
            const style = document.createElement('style');
            style.id = '272-cssom-context-material';
            style.textContent = [
                ':root{--SmartThemeBodyColor:rgb(34,34,34)!important;--SmartThemeBlurTintColor:transparent!important}',
                '.r272-cssom-context{color:rgb(34,34,34)!important;background-color:transparent!important;background-image:' + image + '!important;background-size:cover!important;background-repeat:no-repeat!important;background-position:center center!important;background-attachment:scroll!important;backdrop-filter:none!important}',
                '.select2-dropdown{color:rgb(34,34,34)!important;background:transparent!important;backdrop-filter:none!important}',
                '.select2-results__options,.select2-results__option,.select2-results .select2-results__option--selectable{background:transparent!important}',
            ].join('\n');
            document.head.append(style);
        }, texture);
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-mp-popover #wbo-mp-pills [data-mp-pill="__all__"]')));
        const initial = await cdp.evalFn(() => {
            const context = document.querySelector('.r272-cssom-context');
            const root = document.querySelector('.wbo-mp-popover');
            const rule = [...document.getElementById('272-cssom-context-material').sheet.cssRules]
                .find((item) => item.selectorText === '.r272-cssom-context');
            return {
                contextAttachment: getComputedStyle(context).backgroundAttachment,
                shellAttachment: root?._wboDropdownShellImage?.attachment || null,
                cssVariable: root?.style.getPropertyValue('--wbo-dropdown-shell-image-attachment').trim() || null,
                fixedFlag: root?.hasAttribute('data-wbo-fixed-host-texture') || false,
                contextClass: context?.className || '',
                contextStyle: context?.getAttribute('style'),
                htmlClass: document.documentElement.className,
                bodyClass: document.body.className,
                rule: rule?.cssText || null,
            };
        });
        assert.equal(initial.contextAttachment, 'scroll', JSON.stringify(initial));
        assert.equal(initial.shellAttachment, 'scroll', JSON.stringify(initial));

        await cdp.evalFn(() => {
            const rule = [...document.getElementById('272-cssom-context-material').sheet.cssRules]
                .find((item) => item.selectorText === '.r272-cssom-context');
            rule.style.setProperty('background-attachment', 'fixed', 'important');
        });
        await tick();
        await waitForCondition(cdp, () => document.querySelector('.wbo-mp-popover')?.style
            .getPropertyValue('--wbo-dropdown-shell-image-attachment').trim() === 'fixed');
        const fixed = await cdp.evalFn(() => {
            const context = document.querySelector('.r272-cssom-context');
            const root = document.querySelector('.wbo-mp-popover');
            const all = root?.querySelector('#wbo-mp-pills [data-mp-pill="__all__"]');
            return {
                contextAttachment: getComputedStyle(context).backgroundAttachment,
                shellAttachment: root?._wboDropdownShellImage?.attachment || null,
                cssVariable: root?.style.getPropertyValue('--wbo-dropdown-shell-image-attachment').trim() || null,
                fixedFlag: root?.hasAttribute('data-wbo-fixed-host-texture') || false,
                allAttachment: getComputedStyle(all).backgroundAttachment,
                contextClass: context?.className || '',
                contextStyle: context?.getAttribute('style'),
                htmlClass: document.documentElement.className,
                bodyClass: document.body.className,
            };
        });
        t.diagnostic(JSON.stringify({ runtime, initial, fixed }));
        assert.equal(fixed.contextAttachment, 'fixed', JSON.stringify(fixed));
        assert.equal(fixed.shellAttachment, 'fixed', JSON.stringify(fixed));
        assert.equal(fixed.cssVariable, 'fixed', JSON.stringify(fixed));
        assert.equal(fixed.allAttachment, 'fixed', JSON.stringify(fixed));
        assert.equal(fixed.fixedFlag, true, JSON.stringify(fixed));
        assert.equal(fixed.contextClass, initial.contextClass, 'only the existing CSSStyleRule changed');
        assert.equal(fixed.contextStyle, initial.contextStyle, 'the real host context inline style stayed unchanged');
        assert.equal(fixed.htmlClass, initial.htmlClass, JSON.stringify(fixed));
        assert.equal(fixed.bodyClass, initial.bodyClass, JSON.stringify(fixed));
        assert.equal(await tick(), 0, 'unchanged CSSOM must not insert probes');
        const rules = await cdp.evalFn(() => {
            const sheet = document.getElementById('272-cssom-context-material').sheet;
            for (let i = 0; i < 201; i++) sheet.insertRule('.irrelevant-' + i + '{}', sheet.cssRules.length);
            return sheet.insertRule('#WorldInfo.r272-cssom-context, #WorldInfo .r272-cssom-context {background-attachment:fixed!important}', sheet.cssRules.length);
        });
        assert.ok(rules > 200);
        await tick();
        const mutate = () => cdp.evalFn(() => {
            const rules = document.getElementById('272-cssom-context-material').sheet.cssRules;
            const rule = rules[rules.length - 1];
            rule.style.setProperty('background-attachment', rule.style.backgroundAttachment === 'fixed' ? 'scroll' : 'fixed', 'important');
        });
        await mutate();
        await tick();
        assert.equal(await cdp.evalFn(() => document.querySelector('.wbo-mp-popover')._wboDropdownShellImage.attachment), 'scroll');
        await cdp.evalFn(() => document.getElementById('wbo-mobile-picker-overlay').dispatchEvent(new Event('wbo:popover-close')));
        await mutate();
        assert.equal(await tick(false), 0);
    }, waterInkSeed);
});

test('272 fixed host textures keep non-mobile sticky headings opaque', async (t) => {
    assert.equal(manifest.version, expectedVersion, 'the test target version must match the fixed plugin snapshot');
    await withHost(async (cdp) => {
        const runtime = await assertLoadedSource(cdp);
        const paints = await cdp.evalFn(async () => {
            const module = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter/bar-mount.js');
            const style = document.createElement('style');
            style.id = '272-non-mobile-fixed-toolbar-semantics';
            style.textContent = [
                '.r272-toolbar-root{position:fixed;left:-10000px;top:0;width:80px;height:80px;background-color:transparent!important;background-image:repeating-linear-gradient(135deg,rgb(32,82,124) 0 4px,rgb(232,185,67) 4px 8px)!important;background-size:8px 8px!important;background-attachment:fixed!important}',
                '.r272-toolbar{background-color:rgba(255,255,255,.4);background-image:none;background-attachment:scroll;color:rgb(42,46,52)}',
            ].join('\n');
            document.head.append(style);
            const texture = 'repeating-linear-gradient(135deg,rgb(32,82,124) 0 4px,rgb(232,185,67) 4px 8px)';
            const run = (rootClass, toolbarClass, mobileAll = false) => {
                const root = document.createElement('div');
                root.className = `r272-toolbar-root ${rootClass}`;
                if (mobileAll) root.dataset.wboPalette = 'host';
                root.style.setProperty('background-color', 'transparent', 'important');
                const toolbar = document.createElement('button');
                toolbar.className = `r272-toolbar ${toolbarClass}`;
                toolbar.style.setProperty('background-color', 'rgba(255,255,255,.4)', 'important');
                toolbar.style.setProperty('background-image', 'none', 'important');
                if (mobileAll) {
                    toolbar.classList.add('wbo-pill');
                    toolbar.dataset.mpPill = '__all__';
                    const rail = document.createElement('div');
                    rail.id = 'wbo-mp-pills';
                    rail.append(toolbar);
                    root.append(rail);
                } else root.append(toolbar);
                document.body.append(root);
                if (mobileAll) {
                    root._wboDropdownShellImage = { image: texture, size: '8px 8px', repeat: 'repeat', position: '0% 0%', attachment: 'fixed' };
                    root._wboDropdownSurfaceImage = root._wboDropdownShellImage;
                }
                module.paintDropdownToolbarSurface(root, toolbar);
                const style = getComputedStyle(toolbar);
                const paint = { color: style.backgroundColor, image: style.backgroundImage, attachment: style.backgroundAttachment };
                root.remove();
                return paint;
            };
            return {
                primaryHead: run('select2-dropdown', 'wbo-dd-group-head'),
                enhancedSticky: run('gr-container-enhanced', 'wbo-enhanced-sticky'),
                mobileAll: run('wbo-mp-popover', 'wbo-pill', true),
            };
        });
        t.diagnostic(JSON.stringify({ runtime, paints }));
        assert.ok(cssRgb(paints.primaryHead.color)?.a >= .99,
            `primary-global group headings must retain an opaque row-masking backing: ${JSON.stringify(paints.primaryHead)}`);
        assert.ok(cssRgb(paints.enhancedSticky.color)?.a >= .99,
            `enhanced clone toolbars must retain an opaque row-masking backing: ${JSON.stringify(paints.enhancedSticky)}`);
        assert.equal(cssRgb(paints.mobileAll.color)?.a, .4,
            `only the ordinary mobile All pill may retain translucent fixed texture paint: ${JSON.stringify(paints.mobileAll)}`);
        assert.equal(paints.primaryHead.attachment, 'fixed', JSON.stringify(paints.primaryHead));
        assert.equal(paints.enhancedSticky.attachment, 'fixed', JSON.stringify(paints.enhancedSticky));
    });
});

test('272 daytime frost material stays consistent across ordinary, primary global, and clone pickers', async (t) => {
    assert.equal(manifest.version, expectedVersion, 'the test target version must match the fixed plugin snapshot');
    await withHost(async (cdp) => {
        const runtime = await assertLoadedSource(cdp);
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = '272-day-frost-semantics';
            style.textContent = [
                ':root{--r272-frost-a:#17436b;--r272-frost-b:#c87f3d;--SmartThemeBodyColor:rgba(255,255,255,.4)!important;--SmartThemeBlurTintColor:rgba(255,255,255,.4)!important}',
                'html,body{background:transparent!important}',
                'body{isolation:isolate!important}',
                'body::before{content:"";position:fixed;inset:0;z-index:-1;pointer-events:none;background-image:repeating-linear-gradient(90deg,var(--r272-frost-a) 0 6px,var(--r272-frost-b) 6px 12px)!important;background-size:12px 100%!important}',
                '.drawer-content{color:rgb(48,50,55)!important;background-color:rgba(255,255,255,.4)!important;background-image:none!important;backdrop-filter:blur(30px)!important;-webkit-backdrop-filter:blur(30px)!important}',
                'body .select2-dropdown{color:rgb(48,50,55)!important;background-color:rgba(255,255,255,.4)!important;background-image:none!important;backdrop-filter:blur(30px)!important;-webkit-backdrop-filter:blur(30px)!important}',
                'body .select2-search--dropdown,body .wbo-mp-search-wrap{color:rgb(48,50,55)!important;background-color:rgba(255,255,255,.21)!important;background-image:none!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}',
                'body .select2-results__options,body .select2-results__option:not(.select2-results__option--group){background-color:transparent!important;background-image:none!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}',
            ].join('\n');
            document.head.append(style);
            const select = document.getElementById('world_info');
            if (select && !jQuery(select).data('select2')) jQuery(select).select2({ width: '100%', closeOnSelect: false });
        });

        const setUnderlay = async (colors) => {
            await cdp.evalFn((values) => {
                document.documentElement.style.setProperty('--r272-frost-a', values[0]);
                document.documentElement.style.setProperty('--r272-frost-b', values[1]);
            }, colors);
            await new Promise((resolve) => setTimeout(resolve, 220));
        };
        const capture = async (route, phase) => {
            const selectors = route === 'ordinary' ? {
                root: '.wbo-mp-popover', search: '.wbo-mp-search-wrap', bar: '.wbo-mp-pills-row', pill: '#wbo-mp-pills .wbo-pill',
                head: '#wbo-mp-list .wbo-mp-sec-head:not(.is-static)', list: '#wbo-mp-list', row: '#wbo-mp-list .wbo-mp-row:not(.is-selected)',
            } : {
                root: `.select2-dropdown[data-wbo-instance-role="${route === 'primary' ? 'primaryGlobal' : 'select2Clone'}"]`,
                search: '.select2-search--dropdown', bar: '.wbo-global-dd-bar', pill: '.wbo-global-dd-bar .wbo-dd-pill',
                head: '.wbo-dd-group-head', list: '.select2-results__options',
                row: 'li.select2-results__option:not(.select2-results__option--group)',
            };
            const state = await cdp.evalFn((query, phaseName) => {
                const root = document.querySelector(query.root);
                const layer = (selector, firstVisible = true) => {
                    const candidates = [...(root?.querySelectorAll(selector) || [])].filter((node) => node.getClientRects().length);
                    const element = candidates[firstVisible ? 0 : candidates.length - 1];
                    if (!element) return null;
                    const style = getComputedStyle(element);
                    const rect = element.getBoundingClientRect();
                    const chain = [];
                    for (let node = element; node && node !== document.body; node = node.parentElement) {
                        const backdrop = getComputedStyle(node).backdropFilter || getComputedStyle(node).getPropertyValue('-webkit-backdrop-filter');
                        if (backdrop && backdrop !== 'none') chain.push({ node: node.className || node.tagName, backdrop });
                    }
                    return {
                        backgroundColor: style.backgroundColor,
                        backgroundImage: style.backgroundImage,
                        backgroundAttachment: style.backgroundAttachment,
                        backdrop: style.backdropFilter || style.getPropertyValue('-webkit-backdrop-filter'),
                        color: style.color,
                        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
                        blurChain: chain,
                    };
                };
                const rootStyle = root && getComputedStyle(root);
                const host = document.getElementById('WorldInfo');
                const context = host?.matches('.drawer-content') ? host : host?.querySelector('.drawer-content') || host;
                const contextStyle = context && getComputedStyle(context);
                const parts = {
                    root: { selector: query.root, firstVisible: false },
                    search: { selector: query.search }, bar: { selector: query.bar }, pill: { selector: query.pill },
                    head: { selector: query.head }, list: { selector: query.list }, row: { selector: query.row },
                };
                const output = { route: phaseName, host: contextStyle && {
                    backgroundColor: contextStyle.backgroundColor,
                    backdrop: contextStyle.backdropFilter || contextStyle.getPropertyValue('-webkit-backdrop-filter'),
                } };
                for (const [name, descriptor] of Object.entries(parts)) {
                    const item = name === 'root' ? root : layer(descriptor.selector, descriptor.firstVisible !== false);
                    if (!item) { output[name] = null; continue; }
                    const rect = name === 'root' ? item.getBoundingClientRect() : item.rect;
                    const paint = name === 'root' ? {
                        backgroundColor: rootStyle.backgroundColor, backgroundImage: rootStyle.backgroundImage,
                        backgroundAttachment: rootStyle.backgroundAttachment, backdrop: rootStyle.backdropFilter || rootStyle.getPropertyValue('-webkit-backdrop-filter'),
                        color: rootStyle.color, blurChain: [{ node: root.className || root.tagName, backdrop: rootStyle.backdropFilter || rootStyle.getPropertyValue('-webkit-backdrop-filter') }],
                        shellBase: rootStyle.getPropertyValue('--wbo-dropdown-shell-base').trim(),
                        surfaceBase: rootStyle.getPropertyValue('--wbo-dropdown-base').trim(),
                        panelSource: root?._wboDropdownPanelSource || null,
                        material: root?._wboDropdownMaterialReference || null,
                    } : item;
                    output[name] = paint;
                    const inset = Math.max(2, Math.min(8, rect.width / 4));
                    output[`${name}Patch`] = {
                        x: Math.max(0, Math.min(innerWidth - 8, name === 'head'
                            ? rect.x + rect.width * .62 : rect.x + rect.width - inset - 6)),
                        y: Math.max(0, Math.min(innerHeight - 8, rect.y + Math.max(2, Math.min(rect.height - 8, rect.height / 2 - 3)))),
                        width: 6, height: 6,
                    };
                }
                output.externalPatch = { x: innerWidth - 10, y: innerHeight - 10, width: 6, height: 6 };
                return output;
            }, selectors, `${route}:${phase}`);
            // Sample through the transparent list away from row actions and the clipped clone edge.
            if (route !== 'ordinary') {
                state.rootPatch = { ...state.listPatch, x: state.headPatch.x };
            }
            const patches = Object.fromEntries(['root', 'search', 'bar', 'pill', 'head', 'list', 'row', 'external'].map((name) => [name, state[`${name}Patch`]]).filter(([, rect]) => rect));
            return { state, pixels: await samplePixelRegions(cdp, patches) };
        };

        const records = [];
        const exercise = async (route) => {
            await setUnderlay(['#17436b', '#c87f3d']);
            const before = await capture(route, 'blue-warm');
            await setUnderlay(['#99ba90', '#fffabe']);
            const after = await capture(route, 'green-gold');
            records.push({ route, before, after });
            const layers = route === 'ordinary' ? ['root', 'search', 'bar', 'pill', 'head', 'list', 'row']
                : ['root', 'bar', 'pill', 'head', 'list', 'row'];
            for (const layer of layers) {
                assert.ok(before.state[layer], `${route}: missing ${layer} layer ${JSON.stringify(before.state)}`);
                assert.ok(after.state[layer], `${route}: missing ${layer} after host underlay change`);
            }
        };

        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-mp-popover #wbo-mp-list .wbo-mp-row')));
        await exercise('ordinary');
        await cdp.evalFn(() => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
        await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-popover'));

        await setUnderlay(['#17436b', '#c87f3d']);
        await cdp.evalFn(() => jQuery('#world_info').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown[data-wbo-instance-role="primaryGlobal"] .wbo-global-dd-bar')));
        await exercise('primary');
        await cdp.evalFn(() => jQuery('#world_info').select2('close'));
        await cdp.evalFn(() => {
            const primary = document.getElementById('world_info');
            const clone = primary.cloneNode(true);
            clone.id = 'r272-day-frost-clone';
            clone.removeAttribute('data-select2-id');
            clone.removeAttribute('data-wbo-global-decorated');
            clone.removeAttribute('data-wbo-dd-instance');
            clone.removeAttribute('style');
            clone.classList.remove('select2-hidden-accessible');
            for (const option of clone.options) option.selected = false;
            document.body.append(clone);
            jQuery(clone).select2({ width: '100%', closeOnSelect: false });
        });
        await setUnderlay(['#17436b', '#c87f3d']);
        await cdp.evalFn(() => jQuery('#r272-day-frost-clone').select2('open'));
        await waitForCondition(cdp, () => Boolean(document.querySelector('.select2-dropdown[data-wbo-instance-role="select2Clone"] .wbo-global-dd-bar')));
        await exercise('clone');

        const difference = (left, right) => left && right
            ? left.reduce((sum, value, index) => sum + Math.abs(value - right[index]), 0) / left.length : 0;
        t.diagnostic(JSON.stringify({ runtime, records: records.map(({ route, before, after }) => ({
            route,
            before: { state: Object.fromEntries(['root', 'search', 'bar', 'pill', 'head', 'list', 'row'].map((key) => [key, before.state[key] && {
                backgroundColor: before.state[key].backgroundColor, backdrop: before.state[key].backdrop,
                blurChain: before.state[key].blurChain, shellBase: before.state[key].shellBase, surfaceBase: before.state[key].surfaceBase,
                panelSource: before.state[key].panelSource, material: before.state[key].material,
            }])), pixels: before.pixels },
            after: { pixels: after.pixels },
        })) }));
        for (const record of records) {
            if (record.route === 'ordinary') {
                for (const sample of [record.before, record.after]) {
                    assert.equal(cssRgb(sample.state.head.backgroundColor)?.a, 1);
                    assert.ok(sample.pixels.head.average);
                }
                assert.ok(difference(record.before.pixels.head.average, record.after.pixels.head.average) < 2.5);
            }
            const alpha = cssRgb(record.before.state.root.backgroundColor)?.a;
            assert.ok(alpha >= .86 && alpha <= .92,
                `${record.route}: light dropdown shell must stay in the readable range ${JSON.stringify(record.before.state.root)}`);
            assert.equal(record.before.state.root.backdrop, await shellBlur(cdp, 30),
                `${record.route}: unexpected shell blur ${JSON.stringify(record.before.state.root)}`);
            if (record.route === 'ordinary') {
                assert.equal(cssRgb(record.before.state.search.backgroundColor)?.a, .21,
                    `${record.route}: search alpha .21 missing ${JSON.stringify(record.before.state.search)}`);
                assert.ok(record.before.state.search.blurChain.length <= 1,
                    `${record.route}: search must not repeat the shell's blur ${JSON.stringify(record.before.state.search.blurChain)}`);
            }
            assert.ok(record.before.state.head.blurChain.length <= 1,
                `${record.route}: sticky heading must not repeat the shell's blur ${JSON.stringify(record.before.state.head.blurChain)}`);
            assert.ok(difference(record.before.pixels.root.average, record.after.pixels.root.average) >= 2.5,
                `${record.route}: internal shell pixel did not follow the external underlay ${JSON.stringify({ before: record.before.pixels.root, after: record.after.pixels.root })}`);
            if (record.route !== 'ordinary') assert.ok(difference(record.before.pixels.head.average, record.after.pixels.head.average) >= 2.5,
                `${record.route}: internal heading pixel did not retain the host glass composite ${JSON.stringify({ before: record.before.pixels.head, after: record.after.pixels.head })}`);
            if (record.route === 'ordinary') assert.ok(difference(record.before.pixels.search.average, record.after.pixels.search.average) >= 2.5,
                `${record.route}: search pixel did not retain its translucent host tint ${JSON.stringify({ before: record.before.pixels.search, after: record.after.pixels.search })}`);
            assert.ok(difference(record.before.pixels.external.average, record.after.pixels.external.average) >= 20,
                `${record.route}: the external high-frequency underlay fixture did not switch ${JSON.stringify({ before: record.before.pixels.external, after: record.after.pixels.external })}`);
        }
    }, seed);
});

test('272 mobile ordinary sticky heading masks scrolling book glyphs while retaining host backdrop', async (t) => {
    assert.equal(manifest.version, expectedVersion, 'the test target version must match the fixed plugin snapshot');
    await withHost(async (cdp) => {
        const runtime = await assertLoadedSource(cdp);
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = '272-sticky-heading-leak-semantics';
            style.textContent = [
                ':root { --SmartThemeBodyColor:rgba(255,255,255,.984)!important; --SmartThemeBlurTintColor:rgba(255,255,255,.76)!important; --SmartThemeChatTintColor:transparent!important; --r272-page-underlay:#17212c; }',
                'html,body { background:transparent!important; }',
                'body { position:relative!important; isolation:isolate!important; }',
                'body::before { content:""; position:fixed; inset:0; z-index:-1; pointer-events:none; background:var(--r272-page-underlay)!important; }',
                '#WorldInfo { color:rgb(42,46,52)!important; background-color:rgba(255,255,255,.76)!important; background-image:none!important; backdrop-filter:blur(20px)!important; -webkit-backdrop-filter:blur(20px)!important; }',
                '.select2-dropdown { color:rgb(42,46,52)!important; background-color:rgba(255,255,255,.76)!important; background-image:none!important; backdrop-filter:blur(20px)!important; -webkit-backdrop-filter:blur(20px)!important; }',
                '.select2-results__options,.select2-results__option,.select2-results .select2-results__option--selectable { background-color:transparent!important; background-image:none!important; }',
            ].join('\n');
            document.head.append(style);
            const host = document.getElementById('WorldInfo');
            for (const property of ['background', 'background-color', 'color', 'backdrop-filter', '-webkit-backdrop-filter']) host?.style.removeProperty(property);
        });
        await cdp.clickSelector('#wbo-mobile-editor-trigger');
        await waitForCondition(cdp, () => Boolean(document.querySelector('.wbo-mp-popover #wbo-mp-list .wbo-mp-row')));

        const setup = await cdp.evalFn(() => {
            const list = document.querySelector('.wbo-mp-popover #wbo-mp-list');
            const section = list?.querySelector('.wbo-mp-sec:not(.wbo-mp-bare-sec)');
            const head = section?.querySelector(':scope > .wbo-mp-sec-head');
            const row = section?.querySelector(':scope > .wbo-mp-sec-body > .wbo-mp-row:not(.is-selected)');
            if (!list || !head || !row) return null;
            row.style.setProperty('position', 'relative', 'important');
            const marker = document.createElement('span');
            marker.dataset.r272LeakMarker = '1';
            marker.textContent = 'MMMMMMMM';
            for (const [name, value] of [
                ['position', 'absolute'], ['left', '50%'], ['top', '2px'], ['z-index', '0'],
                ['display', 'block'], ['width', '120px'], ['height', '24px'], ['overflow', 'visible'],
                ['font', '700 18px/24px monospace'], ['letter-spacing', '1px'], ['white-space', 'nowrap'],
                ['color', 'rgb(255, 0, 255)'], ['-webkit-text-fill-color', 'rgb(255, 0, 255)'],
                ['opacity', '1'], ['pointer-events', 'none'],
            ]) marker.style.setProperty(name, value, 'important');
            row.append(marker);
            const rect = (element) => {
                const value = element.getBoundingClientRect();
                return { x: value.x, y: value.y, width: value.width, height: value.height };
            };
            const h = rect(head), m = rect(marker);
            list.scrollTop = Math.max(0, Math.min(list.scrollHeight - list.clientHeight,
                list.scrollTop + m.y + m.height / 2 - (h.y + h.height / 2)));
            const computed = getComputedStyle(head);
            const host = getComputedStyle(document.getElementById('WorldInfo'));
            const listPaint = getComputedStyle(list);
            const popoverPaint = getComputedStyle(list.closest('.wbo-mp-popover'));
            const rowPaint = getComputedStyle(row);
            const rowRect = rect(row);
            return {
                head: rect(head), marker: rect(marker), list: rect(list), scrollTop: list.scrollTop,
                row: rowRect,
                headPaint: {
                    backgroundColor: computed.backgroundColor,
                    backgroundImage: computed.backgroundImage,
                    backdrop: computed.backdropFilter || computed.getPropertyValue('-webkit-backdrop-filter'),
                },
                listPaint: {
                    backgroundColor: listPaint.backgroundColor,
                    backgroundImage: listPaint.backgroundImage,
                    backdrop: listPaint.backdropFilter || listPaint.getPropertyValue('-webkit-backdrop-filter'),
                },
                popoverPaint: {
                    backgroundColor: popoverPaint.backgroundColor,
                    backgroundImage: popoverPaint.backgroundImage,
                    backdrop: popoverPaint.backdropFilter || popoverPaint.getPropertyValue('-webkit-backdrop-filter'),
                },
                rowPaint: {
                    backgroundColor: rowPaint.backgroundColor,
                    backgroundImage: rowPaint.backgroundImage,
                    backdrop: rowPaint.backdropFilter || rowPaint.getPropertyValue('-webkit-backdrop-filter'),
                },
                hostPaint: {
                    backgroundColor: host.backgroundColor,
                    backdrop: host.backdropFilter || host.getPropertyValue('-webkit-backdrop-filter'),
                },
            };
        });
        assert.ok(setup, 'the ordinary mobile picker must render a grouped book row and sticky heading');
        const idleGeometryReads = await cdp.evalFn(async (resumeTop) => {
            const list = document.querySelector('.wbo-mp-popover #wbo-mp-list');
            if (!list) return null;
            list.scrollTop = 0;
            await new Promise((resolve) => requestAnimationFrame(resolve));
            const heads = [...list.querySelectorAll('.wbo-mp-sec-head')];
            const bodies = [...list.querySelectorAll('.wbo-mp-sec-body')];
            let headReads = 0, bodyReads = 0;
            const originals = [...heads.map((el) => [el, 'head']), ...bodies.map((el) => [el, 'body'])]
                .map(([el, kind]) => {
                    const original = el.getBoundingClientRect.bind(el);
                    Object.defineProperty(el, 'getBoundingClientRect', { configurable: true, value: () => {
                        if (kind === 'head') headReads += 1;
                        else bodyReads += 1;
                        return original();
                    } });
                    return el;
                });
            list.appendChild(document.createComment('r272-idle-geometry-probe'));
            await new Promise((resolve) => requestAnimationFrame(resolve));
            const result = { headReads, bodyReads, scrollTop: list.scrollTop };
            originals.forEach((el) => delete el.getBoundingClientRect);
            list.scrollTop = resumeTop;
            return result;
        }, setup.scrollTop);
        assert.ok(idleGeometryReads, 'the ordinary picker must remain available for idle geometry sampling');
        assert.equal(idleGeometryReads.headReads, 0, JSON.stringify(idleGeometryReads));
        assert.equal(idleGeometryReads.bodyReads, 0, JSON.stringify(idleGeometryReads));
        await new Promise((done) => setTimeout(done, 120));
        const positioned = await cdp.evalFn(() => {
            const list = document.querySelector('.wbo-mp-popover #wbo-mp-list');
            const head = list?.querySelector('.wbo-mp-sec:not(.wbo-mp-bare-sec) > .wbo-mp-sec-head');
            const marker = list?.querySelector('[data-r272-leak-marker]');
            const rect = (element) => {
                const value = element.getBoundingClientRect();
                return { x: value.x, y: value.y, width: value.width, height: value.height };
            };
            if (!list || !head || !marker) return null;
            const h = rect(head), m = rect(marker), l = rect(list);
            const row = marker.closest('.wbo-mp-row');
            return {
                head: h, marker: m, list: l, row: row ? rect(row) : null, scrollTop: list.scrollTop,
                occlusion: list._wboStickyHeadOcclusion || null,
                bodyClip: marker.closest('.wbo-mp-sec-body')?.getAttribute('data-wbo-sticky-head-clip-px') || null,
                bodyClipPath: getComputedStyle(marker.closest('.wbo-mp-sec-body')).clipPath,
                overlap: {
                    x: Math.max(h.x, m.x),
                    y: Math.max(h.y, m.y),
                    width: Math.min(h.x + h.width, m.x + m.width) - Math.max(h.x, m.x),
                    height: Math.min(h.y + h.height, m.y + m.height) - Math.max(h.y, m.y),
                },
            };
        });
        assert.ok(positioned, 'the heading and marker must remain mounted after scrolling');
        assert.ok(positioned.scrollTop > 0, JSON.stringify(positioned));
        assert.ok(positioned.head.y <= positioned.list.y + 1 && positioned.head.y + positioned.head.height > positioned.list.y,
            'the group heading must be sticky at the list edge: ' + JSON.stringify(positioned));
        assert.equal(positioned.row?.height, setup.row.height, 'the paint clip must not change real book-row height');
        assert.equal(positioned.row?.width, setup.row.width, 'the paint clip must not change real book-row width');
        assert.ok(positioned.overlap.width >= 60 && positioned.overlap.height >= 12,
            'the row marker must pass behind a blank portion of the sticky heading: ' + JSON.stringify(positioned));

        const captureMagenta = async (rect) => {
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
                const scaleX = image.width / innerWidth, scaleY = image.height / innerHeight;
                const left = Math.max(0, Math.floor(sampleRect.x * scaleX));
                const top = Math.max(0, Math.floor(sampleRect.y * scaleY));
                const width = Math.max(1, Math.min(image.width - left, Math.ceil(sampleRect.width * scaleX)));
                const height = Math.max(1, Math.min(image.height - top, Math.ceil(sampleRect.height * scaleY)));
                const pixels = context.getImageData(left, top, width, height).data;
                let magentaPixels = 0, total = 0;
                const sums = [0, 0, 0];
                for (let i = 0; i < pixels.length; i += 4) {
                    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
                    if (r > g + 14 && b > g + 14 && Math.abs(r - b) < 100) magentaPixels += 1;
                    sums[0] += r; sums[1] += g; sums[2] += b; total += 1;
                }
                return {
                    rect: sampleRect, total, magentaPixels,
                    magentaFraction: total ? magentaPixels / total : 0,
                    average: total ? sums.map((value) => Math.round(value / total)) : null,
                };
            }, screenshot.data, rect);
        };

        const originalHeadPaint = await cdp.evalFn(() => {
            const head = document.querySelector('.wbo-mp-popover #wbo-mp-list .wbo-mp-sec:not(.wbo-mp-bare-sec) > .wbo-mp-sec-head');
            const body = document.querySelector('.wbo-mp-popover #wbo-mp-list [data-r272-leak-marker]')?.closest('.wbo-mp-sec-body');
            if (!head || !body) return null;
            const properties = ['background-color', 'background-image', 'backdrop-filter', '-webkit-backdrop-filter', 'box-shadow'];
            const headSaved = Object.fromEntries(properties.map((name) => [name, {
                value: head.style.getPropertyValue(name), priority: head.style.getPropertyPriority(name),
            }]));
            const bodySaved = Object.fromEntries(['clip-path', '-webkit-clip-path'].map((name) => [name, {
                value: body.style.getPropertyValue(name), priority: body.style.getPropertyPriority(name),
            }]));
            head.style.setProperty('background-color', 'transparent', 'important');
            head.style.setProperty('background-image', 'none', 'important');
            head.style.setProperty('backdrop-filter', 'none', 'important');
            head.style.setProperty('-webkit-backdrop-filter', 'none', 'important');
            head.style.setProperty('box-shadow', 'none', 'important');
            body.style.setProperty('clip-path', 'none', 'important');
            body.style.setProperty('-webkit-clip-path', 'none', 'important');
            return { headSaved, bodySaved };
        });
        assert.ok(originalHeadPaint, 'the probe must expose the exact marker area for its control sample');
        await new Promise((done) => setTimeout(done, 80));
        const exposedControl = await captureMagenta(positioned.overlap);
        await cdp.evalFn((saved) => {
            const head = document.querySelector('.wbo-mp-popover #wbo-mp-list .wbo-mp-sec:not(.wbo-mp-bare-sec) > .wbo-mp-sec-head');
            const body = document.querySelector('.wbo-mp-popover #wbo-mp-list [data-r272-leak-marker]')?.closest('.wbo-mp-sec-body');
            if (!head || !body) return;
            for (const [name, value] of Object.entries(saved.headSaved)) {
                if (value.value) head.style.setProperty(name, value.value, value.priority);
                else head.style.removeProperty(name);
            }
            for (const [name, value] of Object.entries(saved.bodySaved)) {
                if (value.value) body.style.setProperty(name, value.value, value.priority);
                else body.style.removeProperty(name);
            }
        }, originalHeadPaint);
        await new Promise((done) => setTimeout(done, 80));
        const paintedHead = await captureMagenta(positioned.overlap);
        const backdropPatch = {
            x: positioned.head.x + positioned.head.width * 0.82,
            y: positioned.head.y + positioned.head.height / 2 - 4,
            width: 8,
            height: 8,
        };
        const darkBackdrop = await samplePixels(cdp, backdropPatch);
        await cdp.evalFn(() => document.documentElement.style.setProperty('--r272-page-underlay', '#f4ecdb'));
        await new Promise((done) => setTimeout(done, 120));
        const warmBackdrop = await samplePixels(cdp, backdropPatch);
        const backdropDelta = darkBackdrop.average && warmBackdrop.average
            ? Math.hypot(...darkBackdrop.average.map((value, index) => value - warmBackdrop.average[index]))
            : 0;

        t.diagnostic(JSON.stringify({
            runtime, setup, positioned, exposedControl, paintedHead,
            backdropPatch, darkBackdrop, warmBackdrop, backdropDelta,
        }));
        assert.ok(exposedControl.magentaPixels >= 20,
            'the control sample must prove row glyphs occupy the exact heading area: ' + JSON.stringify(exposedControl));
        assert.equal(cssRgb(setup.headPaint.backgroundColor)?.a, 1);
        assert.equal(positioned.occlusion?.strategy, 'solid-heading');
        assert.equal(positioned.occlusion.clippedBodies, 0);
        assert.equal(positioned.bodyClipPath, 'none');
        assert.equal(paintedHead.magentaPixels, 0);
        assert.ok(paintedHead.magentaFraction <= exposedControl.magentaFraction * 0.08,
            'the painted sticky heading must hide row glyphs: control=' + JSON.stringify(exposedControl) + ' painted=' + JSON.stringify(paintedHead));
        assert.ok(darkBackdrop.average && warmBackdrop.average && backdropDelta < 2.5,
            'a solid heading must not reveal the page underlay: ' + JSON.stringify({ darkBackdrop, warmBackdrop, backdropDelta }));
        assert.match(setup.hostPaint.backdrop || '', /blur\(20px\)/, JSON.stringify(setup));
        assert.equal(setup.headPaint.backdrop, 'none', JSON.stringify(setup));

        const hit = await cdp.evalFn((point) => {
            const list = document.querySelector('.wbo-mp-popover #wbo-mp-list');
            const head = list?.querySelector('.wbo-mp-sec:not(.wbo-mp-bare-sec) > .wbo-mp-sec-head');
            const target = document.elementFromPoint(point.x, point.y);
            return {
                target: target?.tagName || null,
                hitsHead: Boolean(head && target && (target === head || head.contains(target))),
                ariaExpanded: head?.getAttribute('aria-expanded') || null,
            };
        }, { x: positioned.overlap.x + positioned.overlap.width / 2, y: positioned.overlap.y + positioned.overlap.height / 2 });
        assert.equal(hit.hitsHead, true,
            'the sticky heading remains the hit target where scrolling row pixels were clipped: ' + JSON.stringify(hit));
        await cdp.clickSelector('.wbo-mp-sec:not(.wbo-mp-bare-sec) > .wbo-mp-sec-head[data-mp-toggle]');
        await waitForCondition(cdp, () => document.querySelector('.wbo-mp-sec:not(.wbo-mp-bare-sec) > .wbo-mp-sec-head[data-mp-toggle]')?.getAttribute('aria-expanded') === 'false');
        const collapsed = await cdp.evalFn(() => {
            const head = document.querySelector('.wbo-mp-sec:not(.wbo-mp-bare-sec) > .wbo-mp-sec-head[data-mp-toggle]');
            const section = head?.closest('.wbo-mp-sec');
            return {
                ariaExpanded: head?.getAttribute('aria-expanded') || null,
                visibleRows: [...(section?.querySelectorAll('.wbo-mp-row') || [])].filter((row) => row.getClientRects().length).length,
            };
        });
        const headingAlpha = async () => cssRgb(await cdp.evalFn(() =>
            getComputedStyle(document.querySelector('#wbo-mp-list .wbo-mp-sec-head')).backgroundColor))?.a;
        assert.equal(await headingAlpha(), 1);
        assert.equal(collapsed.ariaExpanded, 'false', JSON.stringify(collapsed));
        assert.equal(collapsed.visibleRows, 0, JSON.stringify(collapsed));
        await cdp.clickSelector('.wbo-mp-sec:not(.wbo-mp-bare-sec) > .wbo-mp-sec-head[data-mp-toggle]');
        await waitForCondition(cdp, () => document.querySelector('.wbo-mp-sec:not(.wbo-mp-bare-sec) > .wbo-mp-sec-head[data-mp-toggle]')?.getAttribute('aria-expanded') === 'true');
        const reopenedRows = await cdp.evalFn(() => {
            const head = document.querySelector('.wbo-mp-sec:not(.wbo-mp-bare-sec) > .wbo-mp-sec-head[data-mp-toggle]');
            return [...(head?.closest('.wbo-mp-sec')?.querySelectorAll('.wbo-mp-row') || [])].filter((row) => row.getClientRects().length).length;
        });
        assert.equal(await headingAlpha(), 1);
        assert.equal(reopenedRows, 10, 'the same group rows must return after the sticky head is expanded');

        const afterDisconnect = await cdp.evalFn(async () => {
            const overlay = document.querySelector('.wbo-mp-backdrop');
            const list = document.querySelector('.wbo-mp-popover #wbo-mp-list');
            if (!overlay || !list) return null;
            const writes = [];
            const observer = new MutationObserver((records) => {
                writes.push(...records.map((record) => ({ name: record.attributeName,
                    target: record.target.id || record.target.className || record.target.tagName })));
            });
            observer.observe(list, { attributes: true, subtree: true,
                attributeFilter: ['class', 'style', 'data-wbo-sticky-head-clip-px', 'data-wbo-scroll-hint'] });
            list.appendChild(document.createComment('r272-queue-list-sync'));
            // Let the list observer queue its RAF, then close before the next paint.
            await Promise.resolve();
            overlay.click();
            await Promise.resolve();
            writes.length = 0;
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            await Promise.resolve();
            observer.disconnect();
            return { connected: list.isConnected, writes };
        });
        assert.ok(afterDisconnect && !afterDisconnect.connected, JSON.stringify(afterDisconnect));
        assert.deepEqual(afterDisconnect.writes, [],
            'queued list synchronization must not write attributes after its disposer runs: ' + JSON.stringify(afterDisconnect));

        const sharedCanary = await cdp.evalFn(() => {
            const popover = document.createElement('div');
            popover.className = 'wbo-modal wbo-mp-popover';
            popover.dataset.wboPalette = 'host';
            popover.style.cssText = [
                'position:fixed', 'left:4px', 'top:4px', 'visibility:hidden',
                '--wbo-dropdown-head-base:rgb(29, 43, 61)',
                '--wbo-dropdown-head-backdrop:blur(7px)',
                '--wbo-dropdown-list-backdrop:blur(19px)',
                '--wbo-bg-elevated:rgb(90, 80, 70)',
            ].join(';');
            popover.innerHTML = '<div id="wbo-pop-list" class="wbo-mp-list">'
                + '<div class="wbo-mp-sec"><button class="wbo-mp-sec-head">shared canary</button></div></div>';
            document.body.append(popover);
            const head = popover.querySelector('.wbo-mp-sec-head');
            const style = getComputedStyle(head);
            const result = {
                backgroundColor: style.backgroundColor,
                backdrop: style.backdropFilter || style.getPropertyValue('-webkit-backdrop-filter'),
            };
            popover.remove();
            return result;
        });
        t.diagnostic(JSON.stringify({ idleGeometryReads, afterDisconnect, sharedCanary }));
        assert.equal(sharedCanary.backgroundColor, 'rgb(29, 43, 61)',
            'the shared #wbo-pop-list keeps its pre-existing host head background: ' + JSON.stringify(sharedCanary));
        assert.equal(sharedCanary.backdrop, 'none',
            'the shared #wbo-pop-list does not apply its own blur: ' + JSON.stringify(sharedCanary));
        assert.equal(setup.popoverPaint.backdrop, await shellBlur(cdp, 20), JSON.stringify(setup));
    });
});

test('R13 ordinary sticky heads stay opaque across hot opens, palette changes and reduced blur', async () => {
    await withHost(async cdp => {
        for (const width of [360, 390, 440]) {
            await cdp.setViewport({ ...VIEWPORTS.mobile, width });
            for (const uiStyle of ['classic', 'liquid']) {
                for (const [themeMode, follow, noBlur] of [
                    ['light', true, false], ['light', true, false], ['dark', false, true],
                    ['light', false, false], ['dark', true, true], ['light', true, false],
                ]) {
                    const state = await cdp.evalFn(async ({ uiStyle, themeMode, follow, noBlur }) => {
                        const prefix = '/scripts/extensions/third-party/worldbook-organizer/src/';
                        const host = await import(prefix + 'host.js');
                        const nf = await import(prefix + 'native-filter.js');
                        const settings = host.getSettings();
                        Object.assign(settings, { uiStyle, themeMode, themePalette: follow ? 'host' : 'paper',
                            outsideDropdownFollowHostTheme: follow });
                        document.body.classList.toggle('no-blur', noBlur);
                        nf.applyAllNativeWorldFilters(nf._latestClassification, settings);
                        document.getElementById('wbo-mobile-editor-trigger').click();
                        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
                        const list = document.getElementById('wbo-mp-list');
                        const root = list.closest('.wbo-mp-popover');
                        const result = { palette: root.dataset.wboPalette, classes: root.className,
                            cover: root.style.getPropertyValue('--wbo-shared-head-cover'),
                            heads: [...list.querySelectorAll('.wbo-mp-sec-head')].map(head => getComputedStyle(head).backgroundColor) };
                        document.getElementById('wbo-mobile-picker-overlay').dispatchEvent(new Event('wbo:popover-close'));
                        return result;
                    }, { uiStyle, themeMode, follow, noBlur });
                    assert.equal(state.palette, follow ? 'host' : 'paper');
                    assert.ok(state.heads.length >= 2 && state.heads.every(color => cssRgb(color)?.a === 1),
                        JSON.stringify({ width, uiStyle, themeMode, state }));
                    if (follow) assert.equal(cssRgb(state.cover)?.a, 1);
                }
            }
        }
        assert.deepEqual(cdp.getErrors().consoleErrors, []);
    });
});

async function withHost(run, seedOverride = seed) {
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, {
            viewport: { ...VIEWPORTS.mobile, width: 440, height: 860, deviceScaleFactor: 3 },
            seed: seedOverride,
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

async function samplePixelRegions(cdp, regions) {
    const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    return cdp.evalFn(async (png, samples) => {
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
        return Object.fromEntries(Object.entries(samples).map(([name, sampleRect]) => {
            const left = Math.max(0, Math.floor(sampleRect.x * scaleX));
            const top = Math.max(0, Math.floor(sampleRect.y * scaleY));
            const width = Math.max(1, Math.min(image.width - left, Math.ceil(sampleRect.width * scaleX)));
            const height = Math.max(1, Math.min(image.height - top, Math.ceil(sampleRect.height * scaleY)));
            const pixels = context.getImageData(left, top, width, height).data;
            const totals = [0, 0, 0];
            const counts = new Map();
            let amount = 0;
            for (let index = 0; index < pixels.length; index += 4) {
                const color = [pixels[index], pixels[index + 1], pixels[index + 2]];
                const key = color.join(',');
                counts.set(key, (counts.get(key) || 0) + 1);
                for (let channel = 0; channel < 3; channel++) totals[channel] += color[channel];
                amount++;
            }
            return [name, {
                cssRect: sampleRect,
                mode: [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || null,
                average: amount ? totals.map((value) => Math.round(value / amount)) : null,
                uniqueColors: counts.size,
            }];
        }));
    }, screenshot.data, regions);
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
                        image: element === pop ? getComputedStyle(pop, '::before').backgroundImage : computed.backgroundImage,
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

        const references = await cdp.evalFn(async () => {
            const { clearDropdownMaterialCache } = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter/bar-mount.js');
            const root = document.querySelector('.wbo-mp-popover');
            clearDropdownMaterialCache();
            const read = () => {
                root._wboRefreshSurface();
                const { hostContext, usable, backgroundColor, backgroundImage, shellBackdrop, cacheHit } = root._wboDropdownMaterialReference;
                return { hostContext, usable, backgroundColor, backgroundImage, shellBackdrop, cached: !!cacheHit };
            };
            return [read(), read()];
        });
        assert.equal(references[0].cached, false);
        assert.deepEqual(references[1], { ...references[0], cached: true });
        const dark = await sample('dark', 'dark');
        await cdp.screenshot('272-dark-glass-mobile-dark-underlay');
        await cdp.evalFn(() => document.documentElement.style.setProperty('--r272-page-underlay', '#ffffff'));
        await new Promise((done) => setTimeout(done, 180));
        const light = await sample('light', 'light');
        await cdp.screenshot('272-dark-glass-mobile-light-underlay');
        assert.equal(cssRgb(dark.state.head.background)?.a, 1);
        assert.equal(cssRgb(light.state.head.background)?.a, 1);
        assert.equal(dark.pixels.head.mode, light.pixels.head.mode);
        for (const sample of [dark, light]) {
            assert.ok(sample.contrast.head >= 4.5 && sample.contrast.book >= 4.5, JSON.stringify(sample.contrast));
        }
        assert.notEqual(dark.pixels.book.mode, light.pixels.book.mode);
        t.diagnostic(JSON.stringify({ dark: dark.contrast, light: light.contrast, background: dark.state.head.background }));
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
        // Wait for the asynchronously observed theme rather than sampling the previous CSS rule.
        await waitForCondition(cdp, () => getComputedStyle(document.querySelector('.wbo-mp-popover'), '::before').backgroundImage.includes('92%'));
        const complexBounded = await sample('complex-gradient-conservative-bound', 'dark');
        await cdp.screenshot('272-complex-gradient-conservative-bound');
        await cdp.evalFn(() => {
            const style = document.createElement('style');
            style.id = '272-unsupported-gradient-color-bound';
            style.textContent = '.select2-dropdown { background-image: linear-gradient(90deg, rgba(0,0,0,.25), rebeccapurple 50%, rgba(255,255,255,.25)) !important; }';
            document.head.append(style);
        });
        await new Promise((done) => setTimeout(done, 420));
        await waitForCondition(cdp, () => getComputedStyle(document.querySelector('.wbo-mp-popover'), '::before').backgroundImage.includes('102, 51, 153'));
        const unsupportedBounded = await sample('unsupported-gradient-color-conservative-bound', 'dark');
        await cdp.screenshot('272-unsupported-gradient-color-conservative-bound');
        t.diagnostic(JSON.stringify({ runtime, dark, light, selectedDark, selectedLight, paleDark, paleLight, paleDenseDark, paleDenseLight, darkGlassDark, darkGlassLight, complexBounded, unsupportedBounded }));

        assert.equal(dark.state.material?.hostContext, '#WorldInfo', JSON.stringify(dark));
        assert.equal(dark.state.material?.usable, true, JSON.stringify(dark));
        assert.equal(dark.state.pop?.background, 'rgba(18, 18, 23, 0.82)', JSON.stringify(dark.state.pop));
        assert.equal(dark.state.list?.background, 'rgba(0, 0, 0, 0)', JSON.stringify(dark.state.list));
        assert.equal(dark.state.pop?.backdrop, (await shellBlur(cdp, 26)) + ' saturate(1.2) contrast(1.04)', JSON.stringify(dark.state.pop));
        assert.match(dark.state.pop?.image || '', /linear-gradient/, JSON.stringify(dark.state.pop));
        assert.ok(dark.state.listRows >= 10, JSON.stringify(dark.state));
        assert.ok(dark.pixels.head?.mode && dark.pixels.book?.mode, JSON.stringify(dark.pixels));
        assert.ok(light.pixels.head?.mode && light.pixels.book?.mode, JSON.stringify(light.pixels));
        assert.notEqual(dark.pixels.book.mode, light.pixels.book.mode,
            'the same translucent glass must continue to reveal the changed external page underlay');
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
        assert.equal(cssRgb(paleDark.state.pop.background).a, .86);
        assert.equal(paleDark.state.contrastBackingEnabled, false, 'readable light shell needs no extra backing');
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
        assert.deepEqual(cssRgb(darkGlassDark.state.ink), {r:255, g:255, b:255, a:.984},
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

test('R14 dark override keeps ordinary, external and shared surfaces isolated in both orders', async t => {
    await withHost(async cdp => {
        await cdp.evalFn(async () => {
            const path = '/scripts/extensions/third-party/worldbook-organizer/src/';
            const settings = (await import(path + 'host.js')).getSettings();
            const nf = await import(path + 'native-filter.js');
            settings.dropdownGroupFilterMode = 'external';
            nf.applyAllNativeWorldFilters(nf._latestClassification, settings);
            document.getElementById('WorldInfo').classList.remove('closedDrawer');
            const style = document.createElement('style');
            style.textContent = `
                :root { --SmartThemeBlurTintColor: rgba(232,233,234,.76) !important; --SmartThemeBodyColor: white !important; }
                #WorldInfo, .select2-dropdown {
                    color: white !important; background-color: rgba(18,18,23,.18) !important;
                    background-image: linear-gradient(135deg,rgba(255,255,255,.08),transparent 58%) !important;
                }
                @supports (backdrop-filter: blur(1px)) { .select2-dropdown { backdrop-filter: blur(26px) !important; } }
                .select2-results__options, .select2-results__option { background: transparent !important; color: white !important; }
                body :is(button,button span,input) { -webkit-text-fill-color: white !important; }
                #r14-under { position: fixed; inset: 0; pointer-events: none; overflow: hidden;
                    background: repeating-conic-gradient(#fff 0 25%,#111 0 50%) 0 0 / 20px 20px; }
            `;
            document.head.append(style);
            const under = document.createElement('div');
            under.id = 'r14-under';
            under.textContent = 'AB 字形 '.repeat(3000);
            document.body.append(under);
        });
        const order = ['ordinary', 'external', 'shared'];
        for (const kind of [...order, ...order.reverse()]) {
            const state = await cdp.evalFn(async kind => {
                const q = s => document.querySelector(s);
                const button = { ordinary: '#wbo-mobile-editor-trigger', external: '#wbo-ext-editor-group-trigger',
                    shared: '#world_info + .wbo-popup-select-trigger' }[kind];
                q(button).click();
                await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
                const root = q('.wbo-mp-popover'), list = root.querySelector('.wbo-mp-list');
                const ext = kind === 'external';
                const row = list.querySelector(ext ? '.wbo-ext-group-opt.is-active' : '.wbo-mp-row');
                const rect = row.getBoundingClientRect();
                const ink = [...row.querySelectorAll(ext ? 'span, svg' : '.wbo-mp-row-title')].map(el =>
                    el.tagName === 'svg' ? getComputedStyle(el).stroke : getComputedStyle(el).webkitTextFillColor);
                if (ext) ink.push(getComputedStyle(row).color, getComputedStyle(row).webkitTextFillColor);
                const css = getComputedStyle(root);
                return { bar: getComputedStyle(row).boxShadow, id: list.id, ink, shell: css.backgroundColor, backing: css.getPropertyValue('--wbo-dropdown-contrast-backing'),
                    cover: css.getPropertyValue('--wbo-shared-head-cover'), listPaint: getComputedStyle(list).backgroundColor,
                    selected: row.getAttribute('aria-selected'), rowImage: getComputedStyle(row).backgroundImage,
                    head: list.querySelector('.wbo-mp-sec-head') && getComputedStyle(list.querySelector('.wbo-mp-sec-head')).backgroundColor,
                    rect: { x: rect.right - 7, y: rect.top + 8, width: 3, height: 10 } };
            }, kind);
            assert.equal(cssRgb(state.shell).a, 0.82);
            assert.ok(cssRgb(state.backing)?.a > 0);
            if (kind === 'external') {
                assert.equal(state.selected, 'true');
                assert.match(state.bar, /3px 0px 0px 0px inset/);
                assert.ok(state.ink.length >= 4);
                assert.deepEqual(cssRgb(state.listPaint), cssRgb(state.backing));
                assert.equal(state.cover, '');
            } else {
                assert.equal(state.id, kind === 'ordinary' ? 'wbo-mp-list' : 'wbo-pop-list');
                assert.equal(cssRgb(state.listPaint).a, 0);
                assert.match(state.rowImage, /gradient/);
                if (kind === 'ordinary') assert.equal(cssRgb(state.head).a, 1);
                else assert.equal(state.cover, '');
            }
            const { mode } = await samplePixels(cdp, state.rect);
            const ratios = state.ink.map(color => contrastRatio(color, mode));
            t.diagnostic(JSON.stringify({ kind, mode, ratios }));
            assert.ok(ratios.length && ratios.every(r => r >= 4.5), JSON.stringify(state));
            await cdp.evalFn(() => {
                const pop = document.querySelector('.wbo-mp-popover');
                if (pop.parentNode.matches('.wbo-mp-backdrop')) pop.parentNode.dispatchEvent(new Event('wbo:popover-close'));
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            });
            await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-popover'));
        }
        assert.deepEqual(cdp.getErrors().consoleErrors, []);
    });
});
