import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the isolated Edge fixture suite');
const load = (name) => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed, makeBook, makeEntry } = await import('./entry-groups-fixtures.mjs');
const { openManager, resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

test('entry grouping modal keeps header controls reachable and sticky groups fully painted', async (t) => {
    const world = '弹窗布局回归书';
    const entries = Array.from({ length: 34 }, (_, uid) => makeEntry(uid, {
        comment: `布局条目 ${uid}`,
        disable: uid % 3 === 0,
        displayIndex: uid,
    }));
    for (let index = 0; index < 16; index++) entries.push(makeEntry(34 + index, {
        comment: `ACU-[fixture]-总结条目: 只读数据库组 ${index + 1}`, key: ['数据库'], displayIndex: 34 + index,
    }));
    const seed = createDefaultSeed({
        characters: [], selected_world_info: [],
        worldbooks: { [world]: makeBook(entries) },
        extraPluginSettingsKey: { worldbook_entry_groups: { books: { [world]: {
            groups: [
                { id: 'story', name: '普通组' },
                { id: 'pinned', name: '置顶组' },
            ],
            assignments: Object.fromEntries(entries.slice(0, 24).map((entry, index) => [entry.uid, index < 12 ? 'story' : 'pinned'])),
            pinnedGroupIds: ['pinned'],
            databaseAutoGrouping: true,
        } } } },
    });
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        for (const viewport of [VIEWPORTS.desktop, { ...VIEWPORTS.mobile, width: 360, name: '360x844 phone' }, { ...VIEWPORTS.mobile, width: 390, name: '390x844 phone' }]) {
            await resetAndBoot(cdp, baseUrl, { seed, viewport });
            await cdp.evalFn(() => {
                window.AutoCardUpdaterAPI = {
                    exportTableAsJson() { return {}; },
                    importTableAsJson() { return Promise.resolve(true); },
                    updateCell() { return Promise.resolve(true); },
                    syncWorldbookEntries() { return Promise.resolve(true); },
                };
            });
            await openManager(cdp);
            await cdp.clickSelector('.wbo-book-item .wbo-book-main');
            await cdp.clickSelector('.wbo-book-item [data-acc-extra="open-entry-groups"]');
            await waitForCondition(cdp, () => Boolean(document.querySelector('[data-weg-group-card="story"]')));

            const themes = await cdp.evalFn(async () => {
                const host = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js');
                const panel = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/panel.js');
                const settings = host.getSettings();
                const results = [];
                for (const palette of ['paper', 'ink', 'warm', 'sakura', 'host']) {
                    for (const mode of ['light', 'dark']) {
                        settings.followMainPalette = false;
                        settings.palette = palette;
                        settings.followMainColorMode = false;
                        settings.colorMode = mode;
                        panel.syncEntryGroupsTheme();
                        const modal = document.querySelector('.weg-modal');
                        const body = modal.querySelector('#weg-body');
                        const card = body.querySelector('.weg-group-card');
                        results.push({ palette, mode, paletteAttr: modal.dataset.wegPalette,
                            dark: modal.classList.contains('weg-theme-dark'),
                            surfaces: [modal, body, card].map((el) => getComputedStyle(el).backgroundColor) });
                    }
                }
                settings.followMainPalette = true;
                settings.followMainColorMode = true;
                panel.syncEntryGroupsTheme();
                const followed = document.querySelector('.weg-modal');
                results.push({ follow: true, paletteAttr: followed.dataset.wegPalette,
                    dark: followed.classList.contains('weg-theme-dark') });
                return results;
            });
            assert.equal(themes.length, 11);
            for (const theme of themes.slice(0, 10)) {
                assert.equal(theme.paletteAttr, theme.palette, JSON.stringify(theme));
                assert.equal(theme.dark, theme.mode === 'dark', JSON.stringify(theme));
                assert.equal(new Set(theme.surfaces).size, 3, `surface layers must stay distinct for ${theme.palette}/${theme.mode}: ${JSON.stringify(theme)}`);
            }

            const shell = await cdp.evalFn(() => {
                const modal = document.querySelector('.weg-modal');
                const header = modal.querySelector('.weg-header');
                const tabs = header.querySelector('.weg-page-tabs');
                const body = modal.querySelector('#weg-body');
                const stats = modal.querySelector('#weg-header-stats');
                const actions = [...modal.querySelectorAll('.weg-header-actions button')];
                const target = (selector) => {
                    const el = modal.querySelector(selector);
                    const rect = el?.getBoundingClientRect();
                    if (!rect) return null;
                    const x = rect.left + rect.width / 2;
                    const y = rect.top + rect.height / 2;
                    return { visible: rect.width > 0 && rect.height > 0, hit: el === document.elementFromPoint(x, y) || el.contains(document.elementFromPoint(x, y)),
                        inside: rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight };
                };
                return {
                    width: innerWidth,
                    tabsInHeader: Boolean(tabs),
                    tabsUnique: modal.querySelectorAll('.weg-page-tabs').length,
                    tabCount: tabs?.querySelectorAll('[data-weg-page]').length || 0,
                    statsHiddenFirst: getComputedStyle(stats).display === 'none' || stats.getBoundingClientRect().width === 0,
                    minimizeButtons: modal.querySelectorAll('#weg-btn-minimize, .weg-minimized-pill').length,
                    actionNames: actions.map((button) => button.id || button.dataset.wboFullscreenBtn || ''),
                    lightweight: ['#weg-btn-settings', '#weg-btn-close'].every((selector) => modal.querySelector(selector)?.classList.contains('wbo-icon-btn')),
                    controls: ['#weg-page-entries', '#weg-page-presets', '#weg-btn-settings', '[data-wbo-fullscreen-btn="entry-groups"]', '#weg-btn-close'].map(target),
                    body: { overflowY: getComputedStyle(body).overflowY, paddingTop: parseFloat(getComputedStyle(body).paddingTop) },
                };
            });
            assert.equal(shell.tabsInHeader, true, `${viewport.name}: page tabs belong on the title row`);
            assert.equal(shell.tabsUnique, 1);
            assert.equal(shell.tabCount, 2);
            assert.deepEqual(shell.actionNames, ['weg-btn-settings', 'entry-groups', 'weg-btn-close']);
            assert.equal(shell.minimizeButtons, 0);
            assert.equal(shell.lightweight, true);
            const requiredControls = shell.controls.filter((_, index) => index !== 3 || shell.width <= 767);
            assert.ok(requiredControls.every((control) => control?.visible && control.hit && control.inside), JSON.stringify(shell));
            if (shell.width <= 560) assert.equal(shell.statsHiddenFirst, true, JSON.stringify(shell));
            assert.equal(shell.body.overflowY, 'auto');

            await cdp.clickSelector('#weg-page-presets', { scroll: false });
            assert.deepEqual(await cdp.evalFn(() => [
                document.querySelector('#weg-page-presets').getAttribute('aria-selected'),
                document.querySelector('#weg-save-bar').hidden,
                document.querySelector('#weg-body').hidden,
            ]), ['true', false, true]);
            await cdp.clickSelector('#weg-page-entries', { scroll: false });
            assert.deepEqual(await cdp.evalFn(() => [
                document.querySelector('#weg-page-entries').getAttribute('aria-selected'),
                document.querySelector('#weg-save-bar').hidden,
                document.querySelector('#weg-body').hidden,
            ]), ['true', true, false]);

            await waitForCondition(cdp, () => Boolean(document.querySelector('#weg-body [data-weg-db-group="db-summary"]')));
            await cdp.clickSelector('[data-weg-db-collapse="db-summary"]');
            await waitForCondition(cdp, () => document.querySelector('[data-weg-db-collapse="db-summary"]')?.getAttribute('aria-expanded') === 'true');

            const scrolled = await cdp.evalFn(async () => {
                const body = document.querySelector('#weg-body');
                const rect = (el) => {
                    const r = el.getBoundingClientRect();
                    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
                };
                const reports = [];
                for (const [label, selector, controlSelector] of [
                    ['ungrouped', '[data-weg-group-header="__ungrouped__"]', '[data-weg-group-toggle="__ungrouped__"]'],
                    ['normal', '[data-weg-group-header="story"]', '[data-weg-group-toggle="story"]'],
                    ['pinned', '[data-weg-group-header="pinned"]', '[data-weg-group-toggle="pinned"]'],
                    ['database-readonly', '[data-weg-db-group="db-summary"] [data-weg-db-collapse]', '[data-weg-db-collapse]'],
                ]) {
                    const heading = body.querySelector(selector);
                    if (!heading) { reports.push({ label, present: false }); continue; }
                    const card = heading.closest('.weg-group-card, .weg-db-derived-card');
                    const anchor = card;
                    const targetOffset = -16;
                    const marker = card.querySelector('.weg-entry-row, .weg-db-derived-row');
                    marker?.classList.add('weg-sticky-probe-marker');
                    marker?.style.setProperty('background-color', 'rgb(255, 0, 255)', 'important');
                    marker?.style.setProperty('color', '#fff', 'important');
                    body.scrollTop += anchor.getBoundingClientRect().top - body.getBoundingClientRect().top - targetOffset;
                    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                    const headingRect = rect(heading);
                    const bodyRect = rect(body);
                    const cardRect = rect(card);
                    const title = heading.querySelector('.weg-group-name, .weg-db-derived-name');
                    const titleRect = rect(title);
                    const control = heading.matches(controlSelector) ? heading : heading.querySelector(controlSelector);
                    const controlRect = rect(control);
                    const markerRect = marker ? rect(marker) : null;
                    const markerOverlap = markerRect ? Math.max(0, Math.min(markerRect.bottom, headingRect.bottom) - Math.max(markerRect.top, headingRect.top)) : 0;
                    const topProbe = document.elementFromPoint(Math.min(headingRect.right - 2, headingRect.left + 12), bodyRect.top + 2);
                    const clickX = controlRect.left + controlRect.width / 2;
                    const clickY = controlRect.top + controlRect.height / 2;
                    const hit = document.elementFromPoint(clickX, clickY);
                    const backgrounds = getComputedStyle(heading);
                    reports.push({
                        label, selector, present: true, scrollTop: body.scrollTop,
                        bodyTop: bodyRect.top, bodyBottom: bodyRect.bottom, bodyPaddingTop: parseFloat(getComputedStyle(body).paddingTop),
                        stickyOffset: headingRect.top - bodyRect.top,
                        headingTop: headingRect.top, headingBottom: headingRect.bottom, headingLeft: headingRect.left, headingWidth: headingRect.width,
                        cardTop: cardRect.top, cardBottom: cardRect.bottom,
                        titleTop: titleRect.top, titleBottom: titleRect.bottom,
                        controlTop: controlRect.top, controlBottom: controlRect.bottom,
                        controlHit: hit === control || control.contains(hit),
                        topHit: topProbe === heading || heading.contains(topProbe),
                        marker: markerRect ? { ...markerRect, overlap: markerOverlap, color: getComputedStyle(marker).backgroundColor } : null,
                        backgroundColor: backgrounds.backgroundColor,
                        backgroundImage: backgrounds.backgroundImage, opacity: backgrounds.opacity,
                        hasTitle: Boolean(title?.textContent.trim()),
                        row: (() => {
                            const row = [...card.querySelectorAll('.weg-entry-row, .weg-db-derived-row')]
                                .find((candidate) => {
                                    const bounds = candidate.getBoundingClientRect();
                                    return bounds.top >= Math.max(bodyRect.top, headingRect.bottom)
                                        && bounds.bottom <= bodyRect.bottom;
                                });
                            if (!row) return null;
                            const rowTitle = row.querySelector('.weg-entry-title, .weg-db-derived-title');
                            const toggle = row.querySelector('[data-weg-entry-toggle]');
                            return { title: rect(rowTitle), control: toggle ? rect(toggle) : null, visible: true };
                        })(),
                    });
                }
                return reports;
            });
            for (const report of scrolled) {
                assert.equal(report.present, true, `${viewport.name}: missing ${report.label} fixture`);
                assert.equal(report.hasTitle, true, `${viewport.name}: ${report.label} title missing`);
                assert.ok(report.headingTop >= report.bodyTop - 1, `${viewport.name}: ${report.label} top leaked above scroller: ${JSON.stringify(report)}`);
                assert.ok(report.cardTop < report.bodyTop - 1, `${viewport.name}: ${report.label} fixture did not scroll past its card start: ${JSON.stringify(report)}`);
                assert.ok(Math.abs(report.stickyOffset) <= 1,
                    `${viewport.name}: ${report.label} sticky head must meet the scrollport clipping edge within 1px: ${JSON.stringify(report)}`);
                assert.ok(report.headingBottom <= report.bodyBottom + 1, `${viewport.name}: ${report.label} bottom clipped by scroller: ${JSON.stringify(report)}`);
                assert.ok(report.titleTop >= report.headingTop - 1 && report.titleBottom <= report.headingBottom + 1,
                    `${viewport.name}: ${report.label} heading text clipped: ${JSON.stringify(report)}`);
                assert.ok(report.controlTop >= report.headingTop - 1 && report.controlBottom <= report.headingBottom + 1,
                    `${viewport.name}: ${report.label} heading control clipped: ${JSON.stringify(report)}`);
                assert.equal(report.controlHit, true, `${viewport.name}: ${report.label} pointer misses its heading control`);
                assert.equal(report.topHit, true, `${viewport.name}: ${report.label} top-edge hit must belong to its own painted header`);
                assert.ok(report.marker && report.marker.overlap >= 1 && report.marker.color === 'rgb(255, 0, 255)',
                    `${viewport.name}: ${report.label} high-contrast row must actually pass behind the sticky head: ${JSON.stringify(report)}`);
                // WHY: a flat two-stop opaque gradient also completely covers the marker.
                const assertOpaque = (color, image, opacity) => {
                    assert.equal(opacity, '1');
                    // A translucent tint above an opaque base still paints an opaque pixel.
                    const solidBase = /^rgb\(\d+, \d+, \d+\)$/.test(color);
                    const solidLayer = image.split(/, (?=linear-gradient)/).some(layer =>
                        /^linear-gradient\((rgb\(\d+, \d+, \d+\)), \1\)$/.test(layer));
                    assert.ok(solidBase || solidLayer, JSON.stringify({ color, image, label: report.label }));
                };
                assertOpaque(report.backgroundColor, report.backgroundImage, report.opacity);
                const hoverPoint = await cdp.evalFn(async (selector) => {
                    const body = document.querySelector('#weg-body');
                    const heading = document.querySelector(selector);
                    body.scrollTop += heading.getBoundingClientRect().top - body.getBoundingClientRect().top - 3;
                    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                    const rect = heading.getBoundingClientRect();
                    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
                }, report.selector);
                await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hoverPoint.x, y: hoverPoint.y });
                const hover = await cdp.evalFn((selector) => {
                    const heading = document.querySelector(selector);
                    const style = getComputedStyle(heading);
                    return { active: heading.matches(':hover'), image: style.backgroundImage, color: style.backgroundColor, opacity: style.opacity };
                }, report.selector);
                assert.equal(hover.active, true, `${viewport.name}: ${report.label} hover did not reach its own heading`);
                assertOpaque(hover.color, hover.image, hover.opacity);
                if (report.row?.visible) {
                    assert.ok(report.row.title.top >= report.bodyTop - 1 && report.row.title.bottom <= report.bodyBottom + 1,
                        `${viewport.name}: ${report.label} row title clips at viewport edge: ${JSON.stringify(report)}`);
                    if (report.row.control) {
                        assert.ok(report.row.control.top >= report.bodyTop - 1 && report.row.control.bottom <= report.bodyBottom + 1,
                            `${viewport.name}: ${report.label} row action clips at viewport edge: ${JSON.stringify(report)}`);
                    }
                }
            }

            const layers = await cdp.evalFn(() => {
                const modal = document.querySelector('.weg-modal');
                const body = document.querySelector('#weg-body');
                const card = body.querySelector('.weg-group-card');
                const vars = (el) => getComputedStyle(el).backgroundColor;
                return { shell: vars(modal), tray: vars(body), card: vars(card) };
            });
            t.diagnostic(`${viewport.name} theme/layout: ${JSON.stringify({ themes, scrolled, layers })}`);
            assert.equal(new Set(Object.values(layers)).size, 3, `${viewport.name}: shell, tray, and group card need separate surfaces: ${JSON.stringify(layers)}`);
            assert.equal(await cdp.evalFn(() => document.querySelectorAll('#weg-body [data-weg-db-group] [data-weg-entry-toggle], #weg-body [data-weg-db-group] [data-weg-group-toggle]').length), 0,
                `${viewport.name}: derived database group must stay read-only`);

            if (viewport.width <= 560) {
                const before = await cdp.evalFn(() => document.querySelector('.weg-modal').getBoundingClientRect().height);
                await cdp.clickSelector('[data-wbo-fullscreen-btn="entry-groups"]', { scroll: false });
                const restored = await cdp.evalFn(() => document.querySelector('.weg-modal').getBoundingClientRect().height);
                assert.ok(restored < before, `${viewport.name}: fullscreen button did not restore the window`);
                await cdp.clickSelector('[data-wbo-fullscreen-btn="entry-groups"]', { scroll: false });
                assert.equal(await cdp.evalFn(() => document.querySelector('.weg-modal').getBoundingClientRect().height), before);
            }

            await cdp.clickSelector('[data-weg-entry-row="0"]');
            await waitForCondition(cdp, () => Boolean(document.querySelector('[data-weg-acc-field="comment"]')));
            const inlineUi = await cdp.evalFn(() => ({
                advChev: Boolean(document.querySelector('.weg-acc-advanced > summary > .weg-details-chev')),
                locateInTools: Boolean(document.querySelector('.weg-acc-editor-tools [data-weg-acc-action="locate"].weg-editor-tool-btn')),
                actionsHiddenClean: Boolean(document.querySelector('.weg-acc-actions')?.hidden),
                redoTransform: getComputedStyle(document.querySelector('[data-weg-acc-action="redo"] .wbo-undo-svg')).transform,
            }));
            assert.deepEqual(inlineUi, { advChev: true, locateInTools: true, actionsHiddenClean: true, redoTransform: 'none' },
                `${viewport.name}: R23-38/39 inline editor toolbar, card chevron & clean hidden actions bar`);
            await cdp.evalFn(() => {
                const input = document.querySelector('[data-weg-acc-field="comment"]');
                input.value = `${input.value} · 草稿保护回归`;
                input.dispatchEvent(new Event('input', { bubbles: true }));
            });
            await waitForCondition(cdp, () => document.querySelector('[data-weg-acc-field="status"].is-dirty'));
            assert.equal(await cdp.evalFn(() => document.querySelector('.weg-acc-actions')?.hidden), false,
                `${viewport.name}: R23-39 dirty inline draft reveals .weg-acc-actions`);
            await cdp.clickSelector('#weg-btn-close', { scroll: false });
            assert.equal(await cdp.evalFn(() => Boolean(document.querySelector('#weg-discard-stay-btn'))), true,
                `${viewport.name}: close with an inline draft must request a decision`);
            await cdp.clickSelector('#weg-discard-stay-btn', { scroll: false });
            assert.equal(await cdp.evalFn(() => document.querySelector('.weg-modal-backdrop')?.hidden), false,
                `${viewport.name}: keeping a draft leaves the modal open`);
            await cdp.clickSelector('#weg-btn-close', { scroll: false });
            await cdp.clickSelector('#weg-discard-drop-btn', { scroll: false });
            assert.equal(await cdp.evalFn(() => document.querySelector('.weg-modal-backdrop')?.hidden), true,
                `${viewport.name}: discard confirmation closes after explicit selection`);
        }
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
