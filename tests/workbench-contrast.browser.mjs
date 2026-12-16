import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = (file) => import(pathToFileURL(resolve(suite, 'lib', file)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { launchEdgeCdp, VIEWPORTS } = await load('cdp.mjs');
const { createDefaultSeed, makeEntry, makeBook } = await load('fixtures.mjs');
const { openManager, resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
const plugin = '/scripts/extensions/third-party/worldbook-organizer/';
const output = process.env.WBO_CONTRAST_OUTPUT;

// Composite the computed colors through their real ancestor backgrounds; do not compare raw alpha tokens.
function measureWorkbench({ scope, diff = false }) {
    const root = document.querySelector(scope);
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    ctx.canvas.width = ctx.canvas.height = 1;
    const rgba = (color) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    const over = (color, base) => color.slice(0, 3).map((c, i) => c * color[3] / 255 + base[i] * (1 - color[3] / 255));
    const background = (el) => {
        const chain = [];
        for (let node = el; node; node = node.parentElement) chain.unshift(node);
        return chain.reduce((color, node) => over(rgba(getComputedStyle(node).backgroundColor), color), [255, 255, 255]);
    };
    const luminance = (color) => color.map((c) => c / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
        .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    const sample = (selector) => {
        const el = selector ? root.querySelector(selector) : root;
        if (!el) throw new Error('Missing visual sample ' + scope + ' ' + selector);
        const cs = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        const bg = background(el);
        const fg = over(rgba(cs.color), bg);
        const border = over(rgba(cs.borderTopColor), bg);
        const parentBg = background(el.parentElement);
        const borderParent = over(rgba(cs.borderTopColor), parentBg);
        const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
        return { rgb: bg, lum: luminance(bg), fgRgb: fg.slice(0, 3), textContrast: contrast(fg, bg),
            edge: Math.max(contrast(border, bg), contrast(borderParent, parentBg)),
            border: cs.borderTopStyle, borderColor: cs.borderTopColor, divider: cs.borderBottomColor, shadow: cs.boxShadow,
            opacity: cs.opacity, image: cs.backgroundImage, color: cs.color, rect: [rect.x, rect.y, rect.width, rect.height] };
    };
    return diff ? {
        root: sample(''), tray: sample('.wbo-diffview-stage'), head: sample('.wbo-diffview-col-head'),
        on: sample('.wbo-diffview-col'), input: sample('.wbo-diffview-field input'),
        button: sample('.wbo-stitch-chip-btn:not(.is-primary,.is-active)'),
    } : {
        root: sample(''), pane: sample('.wbo-stitch-pane'),
        head: sample('[data-stitch-pane="left"] .wbo-stitch-pane-head'),
        rightHead: sample('[data-stitch-pane="right"] .wbo-stitch-pane-head'),
        tray: sample('.wbo-stitch-list-tray'), on: sample('.wbo-stitch-entry-row.is-on'), off: sample('.wbo-stitch-entry-row.is-off'),
        input: sample('.wbo-stitch-filter-input'), button: sample('.wbo-stitch-chip-btn:not(.is-primary,.is-active)'),
        seg: sample('.wbo-stitch-seg-btn.is-active'), pill: sample('.wbo-stitch-status-pill.is-active'),
        switchOn: sample('.wbo-stitch-entry-row.is-on .wbo-stitch-switch[aria-checked="true"]'),
        switchOff: sample('.wbo-stitch-entry-row.is-off .wbo-stitch-switch[aria-checked="false"]'),
        pillSame: sample('.wbo-stitch-row-diff-btn.is-status-same'),
        pillMod: sample('.wbo-stitch-row-diff-btn.is-status-modified'),
        pillOnly: sample('.wbo-stitch-row-diff-btn.is-status-only'),
        // Phones fold 收藏/复制/删除 into one ··· (R43 mobile note); both forms share the ghost class.
        rowAction: sample('.wbo-stitch-entry-controls .wbo-stitch-row-act:not(.is-compare)'),
        dotOnly: sample('.wbo-stitch-status-pill[data-status-pill="only"] .wbo-stitch-legend-dot.is-only'),
        dotMod: sample('.wbo-stitch-status-pill[data-status-pill="modified"] .wbo-stitch-legend-dot.is-modified'),
        dotOnlyPill: sample('[data-status-strip="left"] [data-status-pill="only"]'),
        dotModPill: sample('[data-status-strip="left"] [data-status-pill="modified"]'),
    };
}

async function toggleContrast(cdp, enabled) {
    await cdp.send('Page.bringToFront');
    await cdp.evalFn(async (on) => {
        const link = [...document.querySelectorAll('link[rel="stylesheet"]')].find((el) => el.href.includes('91-workbench-contrast.css'));
        if (link?.sheet) link.sheet.disabled = !on;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        await new Promise((r) => setTimeout(r, 160));
    }, enabled);
}

function geometrySpread(before, after) {
    return Math.max(...Object.keys(before).flatMap((key) => before[key].rect.map((v, i) => Math.abs(v - after[key].rect[i]))));
}

function rgbDistance(a, b) {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function rgbChroma(rgb) {
    return Math.max(rgb[0], rgb[1], rgb[2]) - Math.min(rgb[0], rgb[1], rgb[2]);
}

function checkHierarchy(before, after, label, { diff = false } = {}) {
    const problems = [];
    const check = (ok, message) => { if (!ok) problems.push(label + ': ' + message); };
    check(after.tray.lum + 0.003 < after.head.lum, 'tray must be visibly darker than header');
    check(after.tray.lum + 0.003 < after.on.lum, 'tray must be visibly darker than enabled card');
    check(after.tray.lum < after.root.lum, 'tray must be darker than outer canvas');
    check(after.on.border === 'solid' && after.on.shadow !== 'none', 'enabled card needs solid border and shadow');
    check(after.on.edge >= 1.05, 'enabled card must retain soft visible border');
    check(geometrySpread(before, after) <= 1, 'same-state geometry must not change');
    for (const key of ['input', 'button']) check(after[key].border === 'solid' && after[key].edge >= 1.05, key + ' must keep soft solid border');
    if (!diff) {
        check(after.off.lum + 0.002 < after.on.lum, 'off card must sit calmer than enabled card');
        check(after.off.border === 'solid' && after.off.opacity === '1', 'off card uses calm solid border without dimming entire card');
        check(after.off.edge >= 1.05, 'off card border must stay legible');
        check(after.pane.border === 'solid' && after.pane.edge >= 1.05, 'pane frame must keep soft solid border');
        check(after.seg.textContrast >= 4.5, 'active segment text contrast must reach AA');
        check(rgbDistance(after.seg.rgb, after.head.rgb) >= 10, 'active segment must have distinct accent tint fill');
        check(after.pill.textContrast >= 4.5, 'active filter pill text contrast must reach AA');
        check(rgbDistance(after.switchOn.rgb, after.switchOff.rgb) >= 20, 'ON switch must clearly separate from OFF switch');
        check(rgbDistance(after.switchOn.rgb, after.head.rgb) >= 20, 'ON switch must separate from neutral header');
        check(rgbChroma(after.switchOn.rgb) >= 12, 'ON switch must carry theme accent color (including classic and host)');
        check(after.head.shadow !== 'none' && after.rightHead.shadow !== 'none', 'two panes need top accent markers');
        check(after.head.shadow !== after.rightHead.shadow, 'left/right pane top markers must be distinguishable');
        // Right-aligned status pills: 相同 stays ultra-light transparent; 有差异 / 仅本侧 keep soft low-saturation fills
        check(after.pillSame.border === 'solid', 'pillSame requires a hairline border');
        for (const pillKey of ['pillMod', 'pillOnly']) {
            check(after[pillKey].border === 'solid' && after[pillKey].edge >= 1.05, pillKey + ' requires soft pill border');
            check(after[pillKey].textContrast >= 4.5, pillKey + ' text contrast must reach AA');
        }
        check(after.rowAction.textContrast >= 4.5, 'rowAction icon must stay legible on the row');
        check(rgbDistance(after.rowAction.rgb, after.on.rgb) <= 16, 'rowAction must stay a ghost button, never a filled chip');
        check(rgbDistance(after.dotOnly.rgb, after.dotOnlyPill.rgb) >= 20, 'only legend dot must stay visible on its filter pill');
        check(rgbDistance(after.dotMod.rgb, after.dotModPill.rgb) >= 20, 'modified legend dot must stay visible on its filter pill');
        check(rgbDistance(after.dotMod.rgb, after.dotOnly.rgb) >= 16, 'modified legend hue must differ from only legend hue');
    }
    return problems;
}

test('R43: five palettes in light/dark, mobile/desktop deliver soft hierarchy, semantic pills, and host-safe accents without changing geometry', { timeout: 300000 }, async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    const evidence = [];
    const failures = [];
    try {
        cdp = await launchEdgeCdp();
        const quick = process.env.WBO_CONTRAST_QUICK === '1';
        const palettes = quick ? ['classic'] : ['classic', 'ink', 'warm', 'sakura', 'host'];
        const modes = quick ? ['light'] : ['light', 'dark'];
        const viewports = quick ? [VIEWPORTS.mobile] : [VIEWPORTS.mobile, VIEWPORTS.desktopWide];
        const book = '层次回归（1）';
        const rightBook = '层次回归（2）';
        for (const viewport of viewports) for (const palette of palettes) for (const mode of modes) {
            const label = `${viewport.mobile ? 'mobile' : 'desktop'}-${palette}-${mode}`;
            console.log('R43 begin', label);
            await resetAndBoot(cdp, url, { viewport, seed: createDefaultSeed({
                worldbooks: {
                    [book]: makeBook([
                        makeEntry(0, { comment: '已开启 · 世界观设定', content: '两侧完全一致的正文内容。' }),
                        makeEntry(1, { comment: '已关闭 · 背景补充', content: '左侧修订前版本正文。', disable: true }),
                        makeEntry(2, { comment: '已开启 · 仅本侧条目', content: '仅在左侧世界书出现的设定。' }),
                    ]),
                    [rightBook]: makeBook([
                        makeEntry(0, { comment: '已开启 · 世界观设定', content: '两侧完全一致的正文内容。' }),
                        makeEntry(1, { comment: '已关闭 · 背景补充', content: '右侧已调整后的版本正文。', disable: true }),
                        makeEntry(3, { comment: '已开启 · 右侧独有条目', content: '右侧对照用的设定条目。' }),
                    ]),
                }, pluginSettings: { themePalette: palette, themeMode: mode, autoScanNewCharacters: false },
            }) });
            if (palette === 'host') await cdp.evalFn((dark) => {
                const style = document.createElement('style');
                style.textContent = `:root { --SmartThemeBlurTintColor: ${dark ? '#242730' : '#faf5e9'}; --SmartThemeBodyColor: ${dark ? '#e4e8ef' : '#292621'}; --SmartThemeBorderColor: transparent; --SmartThemeQuoteColor: ${dark ? '#9ebac9' : '#476878'}; }
                    `;
                document.head.append(style);
                // WHY: Host mode samples the real WorldInfo shell, not a modal-only theme label.
                Object.assign(document.getElementById('WorldInfo').style, {
                    backgroundColor: dark ? '#242730' : '#faf5e9',
                    color: dark ? '#e4e8ef' : '#292621',
                    backgroundImage: 'repeating-linear-gradient(100deg, transparent 0 2px, rgba(128,128,128,.035) 3px 4px)',
                });
            }, mode === 'dark');
            await cdp.send('Page.bringToFront');
            await openManager(cdp);
            assert.equal(await cdp.evalFn(() => performance.getEntriesByType('resource').some(({ name }) => /9[01]-.*\.css/.test(name))), false, 'workbench CSS must remain lazy');
            await cdp.evalFn(async (path, name, other) => {
                const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
                window.contrastStitch = openWorldbookStitchModal({ stack: true, leftBook: name, rightBook: other });
            }, plugin, book, rightBook);
            await waitForCondition(cdp, () => !!document.querySelector('.wbo-stitch-entry-row.is-on')
                && !!document.querySelector('.wbo-stitch-entry-row.is-off')
                && !!document.querySelector('.wbo-stitch-row-diff-btn.is-status-same')
                && !!document.querySelector('.wbo-stitch-row-diff-btn.is-status-modified')
                && !!document.querySelector('.wbo-stitch-row-diff-btn.is-status-only')
                && !!document.querySelector('.wbo-stitch-entry-controls .wbo-stitch-row-act'));
            const stitchArgs = { scope: '.wbo-stitch-modal' };
            await toggleContrast(cdp, false);
            const before = await cdp.evalFn(measureWorkbench, stitchArgs);
            if (output && palette === 'classic' && mode === 'light') await cdp.screenshot('r43-before-' + label);
            await toggleContrast(cdp, true);
            const after = await cdp.evalFn(measureWorkbench, stitchArgs);
            failures.push(...checkHierarchy(before, after, label));
            if (palette === 'host') assert.notEqual(after.root.image, 'none', 'host texture must survive');
            if (output) await cdp.screenshot('r43-stitch-' + label);
            evidence.push({ label, page: 'stitch', before, after, geometryDelta: geometrySpread(before, after) });
            console.log('R43 measured', label, 'stitch');

            await cdp.evalFn(async (path) => {
                window.contrastStitch.close();
                const { openEntryCompareDiffModal } = await import(path + 'src/panel-stitch-diff.js');
                const left = { uid: '0', title: '世界观设定', content: '左侧正文\n需要保留的设定', enabled: true, keys: ['设定'] };
                const right = { ...left, content: '右侧正文\n需要保留的设定' };
                window.contrastDiff = openEntryCompareDiffModal({ pairs: [{ left, right, type: 'modified' }], leftLabel: '来源世界书', rightLabel: '目标世界书' });
            }, plugin);
            await waitForCondition(cdp, () => !!document.querySelector('.wbo-diffview-col'));
            const diffArgs = { scope: '.wbo-diffview-modal', diff: true };
            await toggleContrast(cdp, false);
            const diffBefore = await cdp.evalFn(measureWorkbench, diffArgs);
            await toggleContrast(cdp, true);
            const diffAfter = await cdp.evalFn(measureWorkbench, diffArgs);
            failures.push(...checkHierarchy(diffBefore, diffAfter, label + '-diff', { diff: true }));
            if (output) await cdp.screenshot('r43-diff-' + label);
            evidence.push({ label, page: 'diff', before: diffBefore, after: diffAfter, geometryDelta: geometrySpread(diffBefore, diffAfter) });
            console.log('R43 measured', label, 'diff');
            await cdp.evalFn(() => window.contrastDiff.close());
        }
        // The same sheets serve dedup, but these visual overrides must not affect it.
        await cdp.evalFn(async (path) => {
            const { openWorldbookDedupModal } = await import(path + 'src/panel-dedup.js');
            openWorldbookDedupModal({ stack: true });
        }, plugin);
        await waitForCondition(cdp, () => !!document.querySelector('.wbo-dedup-modal'));
        const dedupSnapshot = () => cdp.evalFn(() => [...document.querySelectorAll('.wbo-dedup-modal, .wbo-dedup-modal *')].map((el) => {
            const cs = getComputedStyle(el);
            return [cs.backgroundColor, cs.borderColor, cs.boxShadow, cs.color, el.getBoundingClientRect().toJSON()];
        }));
        await toggleContrast(cdp, false);
        const dedupBefore = await dedupSnapshot();
        await toggleContrast(cdp, true);
        assert.deepEqual(await dedupSnapshot(), dedupBefore, 'dedup must be pixel-style and geometry unchanged');
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        if (output) {
            mkdirSync(output, { recursive: true });
            writeFileSync(resolve(output, 'r43-colors.json'), JSON.stringify({ evidence, failures }, null, 2));
        }
        await cdp?.close();
        await server.stop();
    }
    assert.deepEqual(failures, [], failures.join('\n'));
    console.log('R43 matrix:', evidence.length, 'page/state samples; max geometry delta:', Math.max(...evidence.map((r) => r.geometryDelta)));
});
