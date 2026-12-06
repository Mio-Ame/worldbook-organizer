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
        const border = over(rgba(cs.borderTopColor), bg);
        const parentBg = background(el.parentElement);
        const borderParent = over(rgba(cs.borderTopColor), parentBg);
        const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
        return { rgb: bg, lum: luminance(bg), edge: Math.max(contrast(border, bg), contrast(borderParent, parentBg)),
            border: cs.borderTopStyle, borderColor: cs.borderTopColor, divider: cs.borderBottomColor, shadow: cs.boxShadow,
            opacity: cs.opacity, image: cs.backgroundImage, color: cs.color, rect: [rect.x, rect.y, rect.width, rect.height] };
    };
    return diff ? {
        root: sample(''), tray: sample('.wbo-diffview-stage'), head: sample('.wbo-diffview-col-head'),
        on: sample('.wbo-diffview-col'), input: sample('.wbo-diffview-field input'),
        button: sample('.wbo-stitch-chip-btn:not(.is-primary,.is-active)'),
    } : {
        root: sample(''), pane: sample('.wbo-stitch-pane'), head: sample('.wbo-stitch-pane-head'),
        tray: sample('.wbo-stitch-list-tray'), on: sample('.wbo-stitch-entry-row.is-on'), off: sample('.wbo-stitch-entry-row.is-off'),
        input: sample('.wbo-stitch-filter-input'), button: sample('.wbo-stitch-chip-btn:not(.is-primary,.is-active)'),
        pill: sample('.wbo-stitch-status-pill.is-active'),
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

function checkHierarchy(before, after, label, { diff = false } = {}) {
    const problems = [];
    const check = (ok, message) => { if (!ok) problems.push(label + ': ' + message); };
    check(after.tray.lum + 0.003 < after.head.lum, 'tray must be visibly darker than header');
    check(after.tray.lum + 0.003 < after.on.lum, 'tray must be visibly darker than enabled card');
    check(after.tray.lum < after.root.lum, 'tray must be darker than outer canvas');
    check(after.on.border === 'solid' && after.on.shadow !== 'none', 'enabled card needs solid border and shadow');
    check(after.on.edge > before.on.edge + 0.05, 'enabled border contrast must increase');
    check(geometrySpread(before, after) <= 1, 'same-state geometry must not change');
    for (const key of ['input', 'button']) check(after[key].edge > before[key].edge + 0.05, key + ' edge must sharpen');
    if (!diff) {
        check(after.off.border === 'dashed' && after.off.opacity === '1', 'off card stays dashed without dimming entire card');
        check(after.off.edge > before.off.edge + 0.05, 'disabled dashed border contrast must increase');
        check(after.pane.edge > before.pane.edge + 0.05, 'pane frame contrast must increase');
        check(after.pill.edge >= before.pill.edge, 'active pill edge must not weaken');
        check(after.head.divider !== before.head.divider, 'header divider must change');
    }
    return problems;
}

test('R43: five palettes in light/dark, mobile/desktop sharpen stitch and compare without changing geometry', { timeout: 300000 }, async () => {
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
        for (const viewport of viewports) for (const palette of palettes) for (const mode of modes) {
            const label = `${viewport.mobile ? 'mobile' : 'desktop'}-${palette}-${mode}`;
            console.log('R43 begin', label);
            await resetAndBoot(cdp, url, { viewport, seed: createDefaultSeed({
                worldbooks: { [book]: makeBook([
                    makeEntry(0, { comment: '已开启 · 世界观设定', content: '保留纸色与主题色，卡片边缘清晰可辨。' }),
                    makeEntry(1, { comment: '已关闭 · 背景补充', content: '虚线边界保留，不降低整卡透明度。', disable: true }),
                    makeEntry(2, { comment: '已开启 · 人物关系', content: '明暗层级不改变保存和操作行为。' }),
                ]) }, pluginSettings: { themePalette: palette, themeMode: mode, autoScanNewCharacters: false },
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
            await cdp.evalFn(async (path, name) => {
                const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
                window.contrastStitch = openWorldbookStitchModal({ stack: true, leftBook: name, rightBook: name });
            }, plugin, book);
            await waitForCondition(cdp, () => !!document.querySelector('.wbo-stitch-entry-row.is-on') && !!document.querySelector('.wbo-stitch-entry-row.is-off'));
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
