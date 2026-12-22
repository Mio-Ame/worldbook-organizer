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
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

async function withHost(viewport, verify, seed = null) {
    const server = createMockStServer();
    const baseUrl = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        await resetAndBoot(cdp, baseUrl, { viewport, seed: seed || createDefaultSeed({
            characters: [], selected_world_info: [],
            worldbooks: { '入口测试书': makeBook([makeEntry(0)]) },
            pluginSettings: { autoScanNewCharacters: false },
            extraPluginSettingsKey: { worldbook_entry_groups: { nativeEntryChoiceSeen: true, books: { '入口测试书': {
                groups: [{ id: 'entry-test-group', name: '入口测试组' }], assignments: { 0: 'entry-test-group' },
            } } } },
        }) });
        await cdp.evalFn(async () => {
            const root = '/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/';
            const lifecycle = await import(`${root}lifecycle.js`);
            lifecycle.stopEntryGrouping();
            const ctx = SillyTavern.getContext();
            const emit = ctx.eventSource.emit;
            const state = window.entryAudit = { blockedLoads: 0, reads: 0, rowScans: 0, observers: [] };
            // Editor rendering must not depend on the fixture's extra prompt-assembly event.
            ctx.eventSource.emit = function (event, ...args) {
                if (event === ctx.eventTypes.WORLDINFO_ENTRIES_LOADED) {
                    state.blockedLoads++;
                    return Promise.resolve();
                }
                return emit.call(this, event, ...args);
            };
            const list = document.getElementById('world_popup_entries_list');
            const pager = document.createElement('div');
            pager.id = 'world_info_pagination';
            pager.innerHTML = '<select style="height:28px;font-size:14px"><option>25</option></select>';
            list.before(pager);
            state.list = list;
            state.pager = pager;
            const NativeObserver = window.MutationObserver;
            window.MutationObserver = class extends NativeObserver {
                constructor(callback) {
                    super(callback);
                    this.entryOwned = /entry-groups\/(?:native-entry-point|lifecycle)\.js/.test(new Error().stack);
                    this.targets = [];
                    if (this.entryOwned) state.observers.push(this);
                }
                observe(target, options) {
                    if (this.entryOwned) this.targets.push({ target, options });
                    return super.observe(target, options);
                }
                disconnect() { this.targets = []; return super.disconnect(); }
            };
            const query = Element.prototype.querySelectorAll;
            Element.prototype.querySelectorAll = function (selector) {
                if (selector.includes('.world_entry') && /entry-groups\/(?:native-entry-point|lifecycle|native-view)\.js/.test(new Error().stack)) state.rowScans++;
                return query.call(this, selector);
            };
            const getById = Document.prototype.getElementById;
            Document.prototype.getElementById = function (id) {
                if (id === 'world_info_pagination' && new Error().stack.includes('/entry-groups/native-entry-point.js')) state.reads++;
                return getById.call(this, id);
            };
            await lifecycle.startEntryGrouping('entry-selection-test');
            await new Promise((resolve) => setTimeout(resolve, 100));
        });
        await verify(cdp);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
}

async function changeSelection(cdp, method, selected = true, bookName = '入口测试书') {
    await cdp.evalFn(({ method, selected, bookName }) => {
        const select = document.getElementById('world_editor_select');
        select.value = selected ? [...select.options].find((option) => option.textContent === bookName).value : '';
        if (method === 'jquery') window.jQuery(select).trigger('change');
        else select.dispatchEvent(new Event('change', { bubbles: true }));
    }, { method, selected, bookName });
    if (selected) await waitForCondition(cdp, () => window.entryAudit.blockedLoads > 0 && window.entryAudit.list.querySelector('.world_entry'), 10000);
    await cdp.evalFn(() => new Promise((resolve) => setTimeout(resolve, 120)));
}

async function setPreferences(cdp, patch) {
    await cdp.evalFn(async (patch) => {
        const { getSettings } = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js');
        Object.assign(getSettings(), patch);
        const ctx = SillyTavern.getContext();
        await ctx.eventSource.emit(ctx.eventTypes.EXTENSION_SETTINGS_LOADED);
        await new Promise((resolve) => setTimeout(resolve, 100));
    }, patch);
}

async function assertDormant(cdp) {
    assert.deepEqual(await cdp.evalFn(async () => {
        const { getNativeGroupingPreferences } = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js');
        const state = window.entryAudit;
        return {
            active: getNativeGroupingPreferences().active,
            imports: performance.getEntriesByType('resource').filter((entry) => entry.name.includes('/entry-groups/native-view.js')).length,
            rowScans: state.rowScans,
            broadObservers: state.observers.flatMap((observer) => observer.targets).filter(({ target, options }) => options.subtree || target === state.list || target.matches?.('.world_entry')).length,
            sameList: document.getElementById('world_popup_entries_list') === state.list,
            samePager: document.getElementById('world_info_pagination') === state.pager,
        };
    }), { active: false, imports: 0, rowScans: 0, broadObservers: 0, sameList: true, samePager: true });
}

for (const device of ['desktop', 'mobile']) {
    test(`${device} drawer entry separates manager and stateful grouping switch`, async () => {
        await withHost(VIEWPORTS[device], async (cdp) => {
            await changeSelection(cdp, 'native');
            const state = await cdp.evalFn(async () => {
                const { getNativeGroupingPreferences } = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js');
                const manager = document.getElementById('weg-native-group-manager');
                const toggle = document.getElementById('weg-native-group-enabled');
                const track = toggle.querySelector('.weg-native-entry-track');
                const knob = track?.firstElementChild;
                const a = manager.getBoundingClientRect();
                const b = toggle.getBoundingClientRect();
                return { prefs: getNativeGroupingPreferences(), manager: manager.textContent.trim(),
                    managerArrowGlyph: manager.textContent.includes('↗'),
                    managerHasExternalSvg: Boolean(manager.querySelector('.weg-native-entry-external')),
                    toggle: toggle.querySelector('.weg-native-visibility-label')?.textContent.trim(),
                    gap: b.left - a.right, checked: toggle.getAttribute('aria-checked'), disabled: toggle.disabled,
                    track: Boolean(track), knob: Boolean(knob), trackColor: track && getComputedStyle(track).backgroundColor,
                    knobColor: knob && getComputedStyle(knob).backgroundColor,
                    knobLeft: knob?.getBoundingClientRect().left, managerBorder: getComputedStyle(manager).borderStyle };
            });
            assert.equal(state.manager, '管理分组');
            assert.equal(state.managerArrowGlyph, false, 'the manager label must not use a Unicode arrow glyph');
            assert.equal(state.managerHasExternalSvg, false, 'the manager button is plain text without an external-link mark');
            assert.equal(state.toggle, '分组');
            assert.ok(state.gap >= 6 && state.gap <= 8, JSON.stringify(state));
            assert.equal(state.checked, String(state.prefs.active));
            assert.equal(state.disabled, !state.prefs.enabled);
            assert.equal(state.track, true, 'the switch needs a visible track');
            assert.equal(state.knob, true, 'the switch needs a visible movable knob');
            assert.notEqual(state.knobColor, 'rgba(0, 0, 0, 0)', 'the off-state knob uses the current theme ink instead of a fixed palette variable');
            assert.equal(state.prefs.enabled, true, 'the stored permission remains enabled');
            assert.notEqual(state.managerBorder, 'none', 'manager opens from its own outlined button');
            await cdp.clickSelector('#weg-native-group-enabled');
            await waitForCondition(cdp, () => document.getElementById('weg-native-group-enabled')?.getAttribute('aria-checked') === 'true'
                && document.querySelector('.weg-native-group-heading[data-group-id="entry-test-group"]'));
            const on = await cdp.evalFn(async () => {
                const { getNativeGroupingPreferences } = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js');
                const toggle = document.getElementById('weg-native-group-enabled');
                const track = toggle.querySelector('.weg-native-entry-track');
                return { active: getNativeGroupingPreferences().active, checked: toggle.getAttribute('aria-checked'),
                    trackColor: getComputedStyle(track).backgroundColor, knobColor: getComputedStyle(track.firstElementChild).backgroundColor,
                    knobLeft: track.firstElementChild.getBoundingClientRect().left,
                    groups: document.querySelectorAll('.weg-native-group-heading').length };
            });
            assert.equal(on.active, true);
            assert.equal(on.checked, 'true');
            assert.notEqual(on.trackColor, state.trackColor, 'on/off track colors must differ');
            assert.equal(on.knobColor, 'rgb(255, 255, 255)', 'the on-state knob also stays pure white');
            assert.ok(on.knobLeft > state.knobLeft, `the knob moves to the on position: ${JSON.stringify({ state, on })}`);
            assert.equal(on.groups, 1, 'the real group header appears with the enabled native view');
            await cdp.clickSelector('#weg-native-group-enabled');
            await waitForCondition(cdp, () => document.getElementById('weg-native-group-enabled')?.getAttribute('aria-checked') === 'false'
                && !document.querySelector('.weg-native-group-heading'));
            assert.equal(await cdp.evalFn(async () => (await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/host.js')).getNativeGroupingPreferences().active), false);
        });
    });

    test(`${device} page size and grouping stay paired across pagination widths and rerenders`, async () => {
        await withHost(VIEWPORTS[device], async (cdp) => {
            await changeSelection(cdp, 'native');
            for (const width of [540, 360, 320, 540]) {
                await cdp.evalFn((width) => {
                    const pager = window.entryAudit.pager;
                    pager.style.cssText = `width:${width}px;max-width:100%;display:block`;
                    pager.innerHTML = '<div class="paginationjs" style="display:flex;flex-wrap:wrap;gap:8px"><div class="paginationjs-pages" style="flex:1 0 210px;height:28px">1　2　3　4　5</div><div class="paginationjs-size-changer" style="width:70px"><select style="height:28px;font-size:14px;width:60px"><option>25</option><option>50</option></select></div></div>';
                }, width);
                await waitForCondition(cdp, () => document.querySelectorAll('#weg-native-entry-controls').length === 1);
                const layout = await cdp.evalFn(() => {
                    const size = window.entryAudit.pager.querySelector('select').getBoundingClientRect();
                    const manager = document.getElementById('weg-native-group-manager').getBoundingClientRect();
                    const toggle = document.getElementById('weg-native-group-enabled').getBoundingClientRect();
                    return { sizeTop: size.top, top: manager.top, height: manager.height, sizeHeight: size.height,
                        toggleTop: toggle.top, right: toggle.right, viewport: innerWidth };
                });
                assert.ok(Math.abs(layout.sizeTop - layout.top) <= 1, `page size and grouping must share a row: ${JSON.stringify(layout)}`);
                assert.ok(Math.abs(layout.toggleTop - layout.top) <= 1);
                assert.ok(Math.abs(layout.height - layout.sizeHeight) <= 1);
                assert.ok(layout.right <= layout.viewport);
                await assertDormant(cdp);
            }
            const cleanup = await cdp.evalFn(async () => {
                const pager = window.entryAudit.pager;
                const parent = pager.querySelector('.paginationjs-size-changer');
                const select = parent.querySelector('select');
                const { stopEntryGrouping } = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/lifecycle.js');
                stopEntryGrouping();
                return { sameSelect: select === parent.querySelector('select'), nativeClass: parent.className, width: parent.style.width,
                    entry: Boolean(document.getElementById('weg-native-entry-controls')) };
            });
            assert.deepEqual(cleanup, { sameSelect: true, nativeClass: 'paginationjs-size-changer', width: '70px', entry: false }, 'stop restores the borrowed page-size shell');
        });
    });

    for (const method of ['native', 'jquery']) {
        test(`${device} ${method} selection mounts dormant entry without editor-loaded event and cleans up on disable`, async () => {
            await withHost(VIEWPORTS[device], async (cdp) => {
                assert.equal(await cdp.evalFn(() => Boolean(document.getElementById('weg-native-entry-controls'))), false);
                await changeSelection(cdp, method);
                assert.equal(await cdp.evalFn(() => Boolean(document.getElementById('weg-native-group-manager'))), true,
                    'selection must mount the entry even when list/pager survive and the extra host event is blocked');
                await assertDormant(cdp);
                await cdp.clickSelector('#weg-native-group-manager');
                await waitForCondition(cdp, () => document.getElementById('weg-modal-backdrop')?.hidden === false);
                await assertDormant(cdp);
                await cdp.clickSelector('#weg-btn-close');
                await changeSelection(cdp, method, false);
                assert.equal(await cdp.evalFn(() => Boolean(document.getElementById('weg-native-entry-controls'))), false, 'empty selection removes the entry');
                await setPreferences(cdp, { showNativeEntryBtn: false });
                await changeSelection(cdp, method);
                await cdp.evalFn(() => window.entryAudit.pager.append(document.createElement('span')));
                await cdp.evalFn(() => new Promise((resolve) => setTimeout(resolve, 80)));
                assert.equal(await cdp.evalFn(() => Boolean(document.getElementById('weg-native-entry-controls'))), false, 'hidden entry stays hidden after selection and pagination rendering');
                await setPreferences(cdp, { showNativeEntryBtn: true, enableNativeGrouping: false });
                await waitForCondition(cdp, () => !document.getElementById('weg-native-entry-controls'));
                assert.equal(await cdp.evalFn(() => Boolean(document.getElementById('weg-native-group-manager'))), false, 'the old disabled preference remains off without a stranded entry');
                await assertDormant(cdp);
                const idleReads = await cdp.evalFn(async () => {
                    const drawer = document.getElementById('WorldInfo');
                    drawer.classList.remove('openDrawer');
                    drawer.classList.add('closedDrawer');
                    await new Promise((resolve) => setTimeout(resolve, 60));
                    window.entryAudit.reads = 0;
                    const notice = document.createElement('div');
                    notice.innerHTML = '<span>测试通知</span>';
                    document.body.append(notice);
                    await new Promise((resolve) => setTimeout(resolve, 60));
                    notice.remove();
                    await new Promise((resolve) => setTimeout(resolve, 60));
                    return window.entryAudit.reads;
                });
                assert.equal(idleReads, 0, 'unrelated body mutations do not recheck the closed editor');
                const cleanup = await cdp.evalFn(async () => {
                    const plugin = await import('/scripts/extensions/third-party/worldbook-organizer/index.js');
                    const select = document.getElementById('world_editor_select');
                    select.dispatchEvent(new Event('change', { bubbles: true }));
                    window.entryAudit.pager.append(document.createElement('span'));
                    await Promise.resolve();
                    plugin.onDisable();
                    window.entryAudit.reads = 0;
                    setTimeout(async () => {
                        select.dispatchEvent(new Event('change', { bubbles: true }));
                        window.jQuery(select).trigger('change');
                        window.entryAudit.pager.append(document.createElement('span'));
                        const ctx = SillyTavern.getContext();
                        await ctx.eventSource.emit(ctx.eventTypes.APP_READY);
                        await ctx.eventSource.emit(ctx.eventTypes.WORLDINFO_ENTRIES_LOADED, '入口测试书');
                    }, 20);
                    await new Promise((resolve) => setTimeout(resolve, 160));
                    return {
                        controls: Boolean(document.getElementById('weg-native-entry-controls')),
                        observers: window.entryAudit.observers.some((observer) => observer.targets.length),
                        reads: window.entryAudit.reads,
                    };
                });
                assert.deepEqual(cleanup, { controls: false, observers: false, reads: 0 }, 'disable cancels queued sync and ignores late selection/shell/host events');
            });
        });
    }
    test(`${device} pagination wrapper receives a delayed page-size shell without row enhancement`, async () => {
        await withHost(VIEWPORTS[device], async (cdp) => {
            await changeSelection(cdp, 'native');
            await cdp.evalFn(() => {
                const wrapper = document.createElement('div');
                wrapper.className = 'paginationjs';
                window.entryAudit.pager.replaceChildren(wrapper);
            });
            await cdp.evalFn(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            await cdp.evalFn(() => {
                const shell = document.createElement('div');
                shell.className = 'paginationjs-size-changer';
                shell.innerHTML = '<select style="height:32px;font-size:14px"><option>50</option></select>';
                window.entryAudit.pager.querySelector('.paginationjs').append(shell);
            });
            await waitForCondition(cdp, () => document.querySelector('.paginationjs-size-changer > #weg-native-entry-controls'), 1200);
            await assertDormant(cdp);
        });
    });
    test(`${device} existing pagination observes delayed internal page-size rendering without row enhancement`, async () => {
        await withHost(VIEWPORTS[device], async (cdp) => {
            await changeSelection(cdp, 'native');
            await cdp.evalFn(async () => {
                const ctx = SillyTavern.getContext();
                await ctx.eventSource.emit(ctx.eventTypes.APP_READY);
            });
            await waitForCondition(cdp, () => document.getElementById('weg-native-entry-controls'));
            const before = await cdp.evalFn(() => document.getElementById('weg-native-entry-controls').style.getPropertyValue('--weg-native-page-height'));
            await cdp.evalFn(() => {
                window.entryAudit.pager.replaceChildren();
                setTimeout(() => {
                    const size = document.createElement('select');
                    size.innerHTML = '<option>50</option>';
                    size.style.setProperty('height', '42px', 'important');
                    size.style.setProperty('font-size', '18px', 'important');
                    window.entryAudit.pager.append(size);
                }, 40);
            });
            await cdp.evalFn(() => new Promise((resolve) => setTimeout(resolve, 200)));
            const after = await cdp.evalFn(() => ({
                height: document.getElementById('weg-native-entry-controls').style.getPropertyValue('--weg-native-page-height'),
                font: document.getElementById('weg-native-entry-controls').style.getPropertyValue('--weg-native-page-font'),
                pagerHeight: `${window.entryAudit.pager.querySelector('select').getBoundingClientRect().height}px`,
            }));
            assert.notEqual(after.height, before, 'existing pager internal rendering must refresh the entry control size');
            assert.equal(after.height, after.pagerHeight);
            assert.equal(after.font, '18px');
            await assertDormant(cdp);
        });
    });
}

test('native group headings keep active text clear, off groups calm, and rows subordinate', async (t) => {
    const world = '原生组头层次测试书';
    const entries = Array.from({ length: 10 }, (_, uid) => makeEntry(uid, {
        comment: `分组样式条目 ${uid}`,
        disable: uid >= 3,
        displayIndex: uid,
    }));
    const seed = createDefaultSeed({
        characters: [], selected_world_info: [],
        worldbooks: { [world]: makeBook(entries) },
        pluginSettings: { autoScanNewCharacters: false },
        extraPluginSettingsKey: { worldbook_entry_groups: { nativeEntryChoiceSeen: true, books: { [world]: {
            groups: [
                { id: 'active', name: '开启组' },
                { id: 'off', name: '全关组' },
            ],
            assignments: Object.fromEntries(entries.slice(0, 3).map((entry) => [entry.uid, 'active']).concat(
                entries.slice(3, 7).map((entry) => [entry.uid, 'off']),
            )),
        } } } },
    });
    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await changeSelection(cdp, 'native', true, world);
        await cdp.clickSelector('#weg-native-group-enabled');
        await waitForCondition(cdp, () => document.querySelector('.weg-native-group-heading[data-group-id="active"]'));
        const active = await cdp.evalFn(() => {
            const heading = document.querySelector('.weg-native-group-heading[data-group-id="active"]');
            const title = heading.querySelector('.weg-native-group-disclosure > span');
            const rows = [...document.querySelectorAll('.world_entry.weg-native-group-member')];
            const activeLast = rows.find((row) => row.getAttribute('uid') === '2');
            const between = document.querySelector('.weg-native-group-heading[data-group-id="off"]');
            return {
                state: heading.getAttribute('data-weg-group-state'),
                count: heading.querySelector('.weg-native-group-count').textContent,
                opacity: getComputedStyle(heading).opacity,
                titleColor: getComputedStyle(title).color,
                titleWeight: getComputedStyle(title).fontWeight,
                indicator: getComputedStyle(heading).borderInlineStartWidth,
                activeIndicatorColor: getComputedStyle(heading).borderInlineStartColor,
                firstRowIndent: getComputedStyle(rows.find((row) => row.getAttribute('uid') === '0')).boxShadow,
                gap: between.getBoundingClientRect().top - activeLast.getBoundingClientRect().bottom,
            };
        });
        assert.equal(active.state, 'on');
        assert.equal(active.count, '已开 3/3 条');
        assert.equal(active.opacity, '1');
        assert.equal(active.titleWeight, '600');
        assert.equal(active.indicator, '3px');
        assert.notEqual(active.activeIndicatorColor, '');
        assert.notEqual(active.firstRowIndent, 'none');
        assert.ok(active.gap >= 6 && active.gap <= 8, `adjacent groups need a measured 6–8px gap: ${JSON.stringify(active)}`);

        await cdp.evalFn(async () => {
            for (const uid of ['3', '4', '5', '6']) document.querySelector(`.world_entry[uid="${uid}"]`)?.classList.add('disabledWIEntry');
            const { syncAllNativeEntryPoints } = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/panel.js');
            syncAllNativeEntryPoints();
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        });
        await waitForCondition(cdp, () => document.querySelector('.weg-native-group-heading[data-group-id="off"]')?.getAttribute('data-weg-group-state') === 'off');
        const inactive = await cdp.evalFn(() => {
            const heading = document.querySelector('.weg-native-group-heading[data-group-id="off"]');
            const title = heading.querySelector('.weg-native-group-disclosure > span');
            return { state: heading.getAttribute('data-weg-group-state'), count: heading.querySelector('.weg-native-group-count').textContent,
                opacity: getComputedStyle(heading).opacity, titleWeight: getComputedStyle(title).fontWeight,
                titleColor: getComputedStyle(title).color, indicator: getComputedStyle(heading).borderInlineStartColor,
                switchOpacity: getComputedStyle(heading.querySelector('.weg-native-group-switch')).opacity,
                checked: heading.querySelector('.weg-native-group-switch').getAttribute('aria-checked') };
        });
        assert.equal(inactive.state, 'off');
        assert.equal(inactive.count, '已开 0/4 条');
        assert.equal(inactive.opacity, '1');
        assert.ok(Number(inactive.titleWeight) < Number(active.titleWeight));
        assert.notEqual(inactive.titleColor, active.titleColor);
        assert.notEqual(inactive.indicator, active.activeIndicatorColor);
        assert.equal(inactive.switchOpacity, '1');
        assert.equal(inactive.checked, 'false');

        const themeSamples = await cdp.evalFn(() => {
            const list = document.getElementById('world_popup_entries_list');
            const samples = [];
            for (const palette of ['paper', 'ink', 'warm', 'sakura', 'host']) {
                for (const mode of ['light', 'dark']) {
                    list.classList.add('weg-native-themed');
                    list.classList.toggle('weg-theme-light', mode === 'light');
                    list.classList.toggle('weg-theme-dark', mode === 'dark');
                    list.dataset.wegPalette = palette;
                    const activeHeading = document.querySelector('.weg-native-group-heading[data-group-id="active"]');
                    const offHeading = document.querySelector('.weg-native-group-heading[data-group-id="off"]');
                    const activeTitle = activeHeading.querySelector('.weg-native-group-disclosure > span');
                    const offTitle = offHeading.querySelector('.weg-native-group-disclosure > span');
                    const tokens = getComputedStyle(list);
                    samples.push({ palette, mode, active: { opacity: getComputedStyle(activeHeading).opacity,
                        weight: getComputedStyle(activeTitle).fontWeight, indicator: getComputedStyle(activeHeading).borderInlineStartColor,
                        background: getComputedStyle(activeHeading).backgroundColor, image: getComputedStyle(activeHeading).backgroundImage },
                    off: { opacity: getComputedStyle(offHeading).opacity, weight: getComputedStyle(offTitle).fontWeight,
                        indicator: getComputedStyle(offHeading).borderInlineStartColor, background: getComputedStyle(offHeading).backgroundColor,
                        image: getComputedStyle(offHeading).backgroundImage,
                        switchOpacity: getComputedStyle(offHeading.querySelector('.weg-native-group-switch')).opacity },
                    tokens: { bg: tokens.getPropertyValue('--weg-bg-elevated').trim(), active: tokens.getPropertyValue('--weg-accent').trim(),
                        muted: tokens.getPropertyValue('--weg-fg-muted').trim() },
                    inline: { activeBg: activeHeading.style.backgroundColor, offBg: offHeading.style.backgroundColor } });
                }
            }
            return samples;
        });
        assert.equal(themeSamples.length, 10);
        for (const sample of themeSamples) {
            assert.equal(sample.active.opacity, '1', JSON.stringify(sample));
            assert.equal(sample.active.weight, '600', JSON.stringify(sample));
            assert.equal(sample.off.opacity, '1', JSON.stringify(sample));
            assert.equal(sample.off.weight, '500', JSON.stringify(sample));
            assert.notEqual(sample.active.indicator, sample.off.indicator, JSON.stringify(sample));
            assert.notEqual(sample.active.background, 'rgba(0, 0, 0, 0)', JSON.stringify(sample));
            assert.notEqual(sample.off.background, 'rgba(0, 0, 0, 0)', JSON.stringify(sample));
            assert.notEqual(sample.active.background, sample.off.background, JSON.stringify(sample));
            assert.equal(sample.off.switchOpacity, '1', JSON.stringify(sample));
        }
        t.diagnostic(`native group heading theme matrix: ${JSON.stringify(themeSamples)}`);

        await cdp.evalFn(async () => {
            const { scrollNativeWorldEntry } = await import('/scripts/extensions/third-party/worldbook-organizer/src/content-scroll.js');
            const row = document.querySelector('.world_entry[uid="6"]');
            scrollNativeWorldEntry(row);
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        });
        await waitForCondition(cdp, () => document.querySelector('.weg-native-sticky-group[data-group-id="off"]:not([hidden])'));
        const sticky = await cdp.evalFn(() => {
            const source = document.querySelector('.weg-native-group-heading[data-group-id="off"]');
            const clone = document.querySelector('.weg-native-sticky-group:not([hidden])');
            if (!clone) return null;
            const title = clone.querySelector('.weg-native-group-disclosure > span');
            return { group: clone.dataset.groupId, state: clone.getAttribute('data-weg-group-state'),
                opacity: getComputedStyle(clone).opacity, titleWeight: getComputedStyle(title).fontWeight,
                sourcePresent: Boolean(source), rect: clone.getBoundingClientRect().toJSON() };
        });
        assert.ok(sticky, 'scrolling activates the sticky group controls');
        assert.equal(sticky.state, 'off');
        assert.equal(sticky.opacity, '1');
        assert.ok(Number(sticky.titleWeight) < Number(active.titleWeight));
        assert.ok(sticky.rect.height >= 34);
    }, seed);
});

test('native entry preserves the real host toolbar rows and page-size hit targets', async (t) => {
    await withHost(VIEWPORTS.desktopWide, async (cdp) => {
        await cdp.evalFn(() => {
            const popup = document.getElementById('world_popup');
            const toolbar = popup.querySelector(':scope > .flex-container');
            const editor = document.getElementById('world_editor_select');
            const sort = document.getElementById('world_info_sort_order');
            const pager = window.entryAudit.pager;
            const editorRow = document.createElement('div');
            editorRow.hidden = true;
            editorRow.append(editor);
            popup.insertBefore(editorRow, toolbar);

            const actions = ['world_popup_new', 'OpenAllWIEntries', 'CloseAllWIEntries', 'world_backfill_memos', 'world_apply_current_sorting']
                .map((id) => {
                    const el = document.createElement('div');
                    el.id = id;
                    el.className = 'menu_button';
                    el.dataset.wboLayoutAction = '1';
                    el.setAttribute('aria-hidden', 'true');
                    return el;
                });
            const search = document.createElement('input');
            search.type = 'search';
            search.id = 'world_info_search';
            search.setAttribute('aria-label', '搜索世界书条目');
            const refresh = document.createElement('button');
            refresh.id = 'world_refresh';
            refresh.type = 'button';
            refresh.className = 'menu_button';
            refresh.setAttribute('aria-label', '刷新');
            pager.id = 'world_info_pagination';
            pager.style.cssText = 'flex:0 1 auto;min-width:0;max-width:100%';
            pager.innerHTML = `<div class="paginationjs">
                <div class="paginationjs-pages">
                    <button type="button" class="paginationjs-first" aria-label="第一页">«</button>
                    <button type="button" class="paginationjs-prev" aria-label="上一页">‹</button>
                    <span class="paginationjs-nav">1-25 .. 52</span>
                    <button type="button" class="paginationjs-next" aria-label="下一页">›</button>
                    <button type="button" class="paginationjs-last" aria-label="最后一页">»</button>
                </div>
                <div class="paginationjs-size-changer">
                    <select aria-label="每页条数"><option>25/page</option><option>50/page</option></select>
                </div>
            </div>`;
            toolbar.classList.add('alignitemscenter');
            toolbar.replaceChildren(...actions, search, sort, refresh, pager);
            toolbar.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;column-gap:8px;row-gap:8px;width:1180px;max-width:100%';
            const hostLayout = document.createElement('style');
            hostLayout.id = 'fixture-host-world-info-toolbar';
            hostLayout.textContent = `
                #WorldInfo .flex-container.alignitemscenter { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
                #WorldInfo [data-wbo-layout-action] { box-sizing:border-box; flex:0 0 32px; width:32px; height:32px; }
                #world_info_search { box-sizing:border-box; flex:0 1 280px; min-width:260px; width:280px; height:32px; }
                #world_info_sort_order { box-sizing:border-box; flex:0 1 350px; min-width:220px; width:350px; height:32px; }
                #world_refresh { box-sizing:border-box; flex:0 0 32px; width:32px; height:32px; }
                #world_info_pagination { flex:0 1 auto; min-width:0; max-width:100%; }
                #world_info_pagination > .paginationjs { display:flex; align-items:center; flex-wrap:nowrap; gap:6px; width:max-content; max-width:100%; min-width:0; }
                .paginationjs-pages { display:flex; flex:1 1 220px; min-width:120px; align-items:center; gap:3px; }
                .paginationjs-pages > button { box-sizing:border-box; flex:0 0 22px; width:22px; height:28px; padding:0; }
                .paginationjs-nav { box-sizing:border-box; flex:1 1 130px; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
                .paginationjs-size-changer { box-sizing:border-box; display:flex; flex:0 0 auto; align-items:center; gap:6px; }
                .paginationjs-size-changer > select { box-sizing:border-box; flex:0 0 64px; width:64px; min-width:64px; height:28px; padding-inline:3px; }
                @media (min-width:681px) and (max-width:1023px) {
                    #world_info_sort_order { flex-basis:360px; width:360px; }
                    .paginationjs-pages { width:300px; }
                }
            `;
            document.head.append(hostLayout);
        });

        const widths = [
            { ...VIEWPORTS.desktopWide },
            { name: '760x860 narrow desktop', width: 760, height: 860, deviceScaleFactor: 1, mobile: false },
            { ...VIEWPORTS.mobile, name: '390x844 phone', width: 390 },
            { ...VIEWPORTS.mobile, name: '360x844 phone', width: 360 },
        ];
        const readLayout = () => cdp.evalFn(() => {
            const toolbar = document.querySelector('#world_popup > .flex-container.alignitemscenter');
            const pager = document.getElementById('world_info_pagination');
            const controls = document.getElementById('weg-native-entry-controls');
            const search = document.getElementById('world_info_search');
            const sort = document.getElementById('world_info_sort_order');
            const refresh = document.getElementById('world_refresh');
            const page = pager.querySelector('.paginationjs-pages');
            const nav = pager.querySelector('.paginationjs-nav');
            const select = pager.querySelector('.paginationjs-size-changer > select');
            const pageArrows = [...pager.querySelectorAll('.paginationjs-first, .paginationjs-prev, .paginationjs-next, .paginationjs-last')];
            const manager = controls?.querySelector('#weg-native-group-manager');
            const toggle = controls?.querySelector('#weg-native-group-enabled');
            const rect = (el) => {
                const r = el.getBoundingClientRect();
                return { x:r.left, y:r.top, right:r.right, bottom:r.bottom, width:r.width, height:r.height, centerY:r.top + r.height / 2 };
            };
            const rowCount = (elements) => elements.map((el) => rect(el).centerY).reduce((rows, center) =>
                rows.some((value) => Math.abs(value - center) <= 1) ? rows : [...rows, center], []).length;
            const children = [...toolbar.children];
            const targetHits = [search, sort, refresh, select, ...pageArrows, manager, toggle]
                .filter(Boolean).map((el) => {
                    const r = el.getBoundingClientRect();
                    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                    return el === hit || el.contains(hit);
                });
            const hostControlStyle = (el) => {
                const style = getComputedStyle(el);
                return Object.fromEntries(["height", "paddingTop", "paddingBottom", "lineHeight", "fontSize"].map((property) => [property, style[property]]));
            };
            return {
                viewport: innerWidth,
                toolbar: { width: toolbar.clientWidth, height: toolbar.getBoundingClientRect().height,
                    rows: rowCount(children), overflow: toolbar.scrollWidth > toolbar.clientWidth + 1,
                    y: Object.fromEntries(children.map((el) => [el.id || el.dataset.wboLayoutAction || el.tagName.toLowerCase(), rect(el).y])),
                    search: rect(search), sort: rect(sort), refresh: rect(refresh), pager: rect(pager),
                    searchFlex: getComputedStyle(search).flex, sortFlex: getComputedStyle(sort).flex,
                    searchMinWidth: getComputedStyle(search).minWidth, sortMinWidth: getComputedStyle(sort).minWidth },
                page: rect(page), nav: rect(nav), select: rect(select), controls: controls ? rect(controls) : null,
                paginationPageHeight: pager.style.getPropertyValue("--weg-native-page-height"),
                manager: manager ? rect(manager) : null, toggle: toggle ? rect(toggle) : null,
                prev: rect(pager.querySelector(".paginationjs-prev")),
                pageArrowHeights: pageArrows.map((el) => rect(el).height),
                managerLabel: manager?.querySelector(".weg-native-entry-label")?.textContent || "",
                managerArrowGlyph: manager?.textContent.includes("↗") || false,
                managerHasSvg: Boolean(manager?.querySelector("svg")),
                managerFlexShrink: manager ? getComputedStyle(manager).flexShrink : null,
                toggleFlexShrink: toggle ? getComputedStyle(toggle).flexShrink : null,
                managerScrolls: Boolean(manager && manager.scrollWidth > manager.clientWidth + 1),
                toggleScrolls: Boolean(toggle && toggle.scrollWidth > toggle.clientWidth + 1),
                selectTooNarrow: select.getBoundingClientRect().width < 70,
                hostStyles: { search: hostControlStyle(search), sort: hostControlStyle(sort), select: hostControlStyle(select) },
                buttonStyles: { manager: manager ? [getComputedStyle(manager).fontSize, getComputedStyle(manager).fontWeight, getComputedStyle(manager).borderRadius] : null,
                    toggle: toggle ? [getComputedStyle(toggle).fontSize, getComputedStyle(toggle).fontWeight, getComputedStyle(toggle).borderRadius] : null },
                controlsParent: controls?.parentElement?.className || null,
                gap: manager && toggle ? rect(toggle).x - rect(manager).right : null,
                selectGap: controls ? rect(controls).x - rect(select).right : null,
                hits: targetHits,
            };
        });
        const before = {};
        for (const viewport of widths) {
            await cdp.setViewport(viewport);
            before[viewport.width] = await readLayout();
        }
        await changeSelection(cdp, 'native');
        const results = [];
        for (const viewport of widths) {
            await cdp.setViewport(viewport);
            await cdp.evalFn(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const layout = await readLayout();
            layout.name = viewport.name;
            layout.before = before[viewport.width];
            results.push(layout);
            assert.ok(Math.abs(layout.controls.width - (layout.manager.width + layout.toggle.width + layout.gap)) <= 1
                && layout.controls.width <= 170,
            `${viewport.name}: compact controls should not reserve blank toolbar width: ${JSON.stringify(layout)}`);
            assert.ok(layout.gap >= 6 && layout.gap <= 8, `${viewport.name}: native controls need a 6–8px gap: ${JSON.stringify(layout)}`);
            assert.ok(layout.selectGap >= 4 && layout.selectGap <= 8, `${viewport.name}: entry controls should sit after the page-size selector: ${JSON.stringify(layout)}`);
            assert.ok(Math.abs(layout.selectGap - 6) <= 1, "page-size and grouping controls retain a 6px gap");
            assert.match(layout.controlsParent, /^paginationjs-size-changer\b/, `${viewport.name}: entry controls stay inside the host's page-size row`);
            assert.ok(layout.toolbar.rows <= layout.before.toolbar.rows, `${viewport.name}: grouping added a host toolbar row: ${JSON.stringify(layout)}`);
            assert.ok(layout.toolbar.height <= layout.before.toolbar.height + 1, `${viewport.name}: grouping increased the toolbar height: ${JSON.stringify(layout)}`);
            assert.equal(layout.toolbar.overflow, false, `${viewport.name}: host toolbar overflows horizontally: ${JSON.stringify(layout)}`);
            assert.ok(Math.abs(layout.manager.centerY - layout.select.centerY) <= 1 && Math.abs(layout.toggle.centerY - layout.select.centerY) <= 1,
                `${viewport.name}: the two entry controls are off the page-size row: ${JSON.stringify(layout)}`);
            assert.equal(layout.managerLabel, "管理分组", "use the plain management label");
            assert.equal(layout.managerArrowGlyph, false, "do not use iOS Emoji arrow glyph");
            assert.equal(layout.managerHasSvg, false, "the manager button carries no decorative arrow");
            assert.equal(layout.managerFlexShrink, "0");
            assert.deepEqual(layout.buttonStyles.manager, layout.buttonStyles.toggle, "management and grouping controls share font size, weight and radius");
            assert.equal(layout.toggleFlexShrink, "0");
            assert.equal(layout.managerScrolls || layout.toggleScrolls, false, "plugin labels fit inside button borders");
            assert.equal(layout.selectTooNarrow, false, "page-size label fits without clipping");
            assert.ok(Math.abs(layout.manager.height - layout.toggle.height) <= 1
                && Math.abs(layout.manager.height - layout.select.height) <= 1,
            "page-size and plugin controls match the preserved native select: " + JSON.stringify(layout));
            assert.ok(Math.abs(layout.select.height - layout.toolbar.search.height) <= 1
                && Math.abs(layout.select.height - layout.toolbar.sort.height) <= 1
                && Math.abs(layout.select.height - layout.toolbar.refresh.height) <= 1,
            "native page-size, search, sort, and refresh retain one shared host height: " + JSON.stringify(layout));
            const rowControlHeights = [layout.toolbar.search.height, layout.toolbar.sort.height, layout.toolbar.refresh.height,
                layout.select.height, layout.manager.height, layout.toggle.height, ...layout.pageArrowHeights];
            assert.ok(Math.max(...rowControlHeights) - Math.min(...rowControlHeights) <= 1,
                "pagination arrows, page-size, and grouping controls share the host toolbar control height: " + JSON.stringify(layout));
            assert.ok(Math.abs(layout.manager.centerY - layout.prev.centerY) <= 1,
                "plugin controls stay vertically centered with the preserved native pager arrows");
            assert.deepEqual(layout.hostStyles, layout.before.hostStyles,
                "grouping preserves native search/sort/select height, padding, line-height and font-size");
            assert.ok(layout.hits.every(Boolean), `${viewport.name}: a host or plugin control missed its actual hit target: ${JSON.stringify(layout)}`);
            if (viewport.width >= 1024) {
                assert.equal(layout.toolbar.rows, 1, `${viewport.name}: wide host search/sort/refresh/pagination must remain one row: ${JSON.stringify(layout)}`);
                assert.ok(Math.abs(layout.toolbar.search.centerY - layout.toolbar.sort.centerY) <= 1
                    && Math.abs(layout.toolbar.sort.centerY - layout.toolbar.refresh.centerY) <= 1
                    && Math.abs(layout.toolbar.refresh.centerY - layout.toolbar.pager.centerY) <= 1,
                `${viewport.name}: search, sort, refresh, and pagination must share the real host row: ${JSON.stringify(layout)}`);
                assert.ok(layout.toolbar.search.width < layout.before.toolbar.search.width - 20
                    && layout.toolbar.sort.width < layout.before.toolbar.sort.width - 20,
                `${viewport.name}: scoped wide layout should release search/sort width only while the entry is mounted: ${JSON.stringify(layout)}`);
            }
            if (layout.before.toolbar.pager.y > layout.before.toolbar.sort.y + 1) {
                assert.ok(layout.toolbar.pager.y > layout.toolbar.sort.y + 1,
                    `${viewport.name}: a pre-existing independent pagination row should remain independent: ${JSON.stringify(layout)}`);
            }
        }

        for (const selector of ['#world_info_search', '#world_info_sort_order', '#world_refresh',
            '.paginationjs-first', '.paginationjs-prev', '.paginationjs-next', '.paginationjs-last']) {
            assert.equal((await cdp.clickSelector(selector)).hit, true, `native toolbar click missed ${selector}`);
        }
        for (const viewport of widths) {
            await cdp.setViewport(viewport);
            const inactiveLayout = await readLayout();
            assert.equal((await cdp.clickSelector('#weg-native-group-enabled')).hit, true);
            await waitForCondition(cdp, () => document.getElementById('weg-native-group-enabled')?.getAttribute('aria-checked') === 'true');
            const activeLayout = await readLayout();
            assert.equal(activeLayout.controlsParent, inactiveLayout.controlsParent, `${viewport.name}: active grouping keeps controls beside the native page-size selector`);
            assert.equal(activeLayout.toolbar.rows, inactiveLayout.toolbar.rows, `${viewport.name}: active grouping adds no toolbar row`);
            assert.equal(activeLayout.toolbar.overflow, false, `${viewport.name}: active grouping does not overflow the host toolbar`);
            assert.ok(Math.abs(activeLayout.manager.centerY - activeLayout.select.centerY) <= 1
                && Math.abs(activeLayout.toggle.centerY - activeLayout.select.centerY) <= 1,
            `${viewport.name}: active grouping controls remain vertically aligned with the page-size selector`);

            assert.equal((await cdp.clickSelector('#weg-native-group-enabled')).hit, true);
            await waitForCondition(cdp, () => document.getElementById('weg-native-group-enabled')?.getAttribute('aria-checked') === 'false');
            const restoredLayout = await readLayout();
            assert.equal(restoredLayout.toolbar.rows, inactiveLayout.toolbar.rows, `${viewport.name}: turning grouping off keeps the native toolbar row count`);
            assert.equal(restoredLayout.toolbar.overflow, false, `${viewport.name}: turning grouping off leaves no toolbar overflow`);
        }
        assert.equal((await cdp.clickSelector('#weg-native-group-manager')).hit, true);
        await waitForCondition(cdp, () => document.querySelector('.weg-modal-backdrop:not([hidden])'));
        await cdp.clickSelector('#weg-btn-close');

        await cdp.evalFn(async () => (await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/lifecycle.js')).stopEntryGrouping());
        await waitForCondition(cdp, () => !document.getElementById('weg-native-entry-controls'));
        await cdp.setViewport(widths[0]);
        const restored = await readLayout();
        assert.ok(Math.abs(restored.toolbar.search.width - before[widths[0].width].toolbar.search.width) <= 1,
            `removing the entry must restore host search width: ${JSON.stringify({ before: before[widths[0].width].toolbar.search, restored: restored.toolbar.search })}`);
        assert.ok(Math.abs(restored.toolbar.sort.width - before[widths[0].width].toolbar.sort.width) <= 1,
            `removing the entry must restore host sort width: ${JSON.stringify({ before: before[widths[0].width].toolbar.sort, restored: restored.toolbar.sort })}`);
        assert.equal(restored.paginationPageHeight, before[widths[0].width].paginationPageHeight,
            "removing the entry restores the host pagination wrapper's original height variable");
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
        const measurements = results.map((layout) => ({
            viewport: layout.name,
            rows: layout.toolbar.rows,
            toolbarHeight: layout.toolbar.height,
            widths: { pageSize: layout.select.width, controls: layout.controls.width, manager: layout.manager.width, toggle: layout.toggle.width },
            heights: { search: layout.toolbar.search.height, sort: layout.toolbar.sort.height, refresh: layout.toolbar.refresh.height,
                pageSize: layout.select.height, manager: layout.manager.height, toggle: layout.toggle.height, arrows: layout.pageArrowHeights },
            centers: { pageSize: layout.select.centerY, manager: layout.manager.centerY, toggle: layout.toggle.centerY, arrows: layout.prev.centerY },
            gaps: { pageSizeToControls: layout.selectGap, controls: layout.gap },
            toolbarOverflow: layout.toolbar.overflow,
            targetsHit: layout.hits.every(Boolean),
        }));
        t.diagnostic(`native host toolbar dimensions, alignment and hit targets: ${JSON.stringify(measurements)}`);
    });
});

test('native whole-group toggle keeps the scrolled entry list mounted and steady', async () => {
    const world = '长列表滚动保持测试书';
    const entries = Array.from({ length: 90 }, (_, uid) => makeEntry(uid, {
        comment: `滚动保持条目 ${uid}`,
        displayIndex: uid,
        disable: false,
    }));
    const seed = createDefaultSeed({
        characters: [], selected_world_info: [],
        worldbooks: { [world]: makeBook(entries) },
        pluginSettings: { autoScanNewCharacters: false },
        extraPluginSettingsKey: { worldbook_entry_groups: { nativeEntryChoiceSeen: true, books: { [world]: {
            groups: [{ id: 'scroll-prefix', name: '前段组' }, { id: 'scroll-test', name: '滚动保持组' }],
            assignments: Object.fromEntries(entries.map((entry) => [entry.uid, entry.uid < 40 ? 'scroll-prefix' : 'scroll-test'])),
        } } } },
    });

    await withHost(VIEWPORTS.desktop, async (cdp) => {
        await changeSelection(cdp, 'native', true, world);
        await cdp.clickSelector('#weg-native-group-enabled');
        await waitForCondition(cdp, () => document.querySelector('.weg-native-group-heading[data-group-id="scroll-test"]'));

        const before = await cdp.evalFn(async (worldName) => {
            const list = document.getElementById('world_popup_entries_list');
            const scroller = list;
            scroller.style.height = '360px';
            scroller.style.overflowY = 'auto';
            const rows = [...list.querySelectorAll('.world_entry[uid]')];
            for (const row of rows) {
                const killSwitch = document.createElement('div');
                killSwitch.setAttribute('name', 'entryKillSwitch');
                killSwitch.classList.toggle('fa-toggle-off', row.classList.contains('disabledWIEntry'));
                killSwitch.classList.toggle('fa-toggle-on', !row.classList.contains('disabledWIEntry'));
                row.append(killSwitch);
            }
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const maxScroll = scroller.scrollHeight - scroller.clientHeight;
            scroller.scrollTop = Math.floor(maxScroll * 0.45);
            await new Promise((resolve) => requestAnimationFrame(resolve));
            const targetSwitch = document.querySelector('.weg-native-group-heading[data-group-id="scroll-test"] .weg-native-group-switch');
            const targetRect = targetSwitch.getBoundingClientRect();

            const worldInfo = await import('/scripts/world-info.js');
            const cache = worldInfo.worldInfoCache;
            const cachedEntries = Object.fromEntries(rows.map((row) => [row.getAttribute('uid'), {
                uid: Number(row.getAttribute('uid')),
                disable: false,
            }]));
            const cachedBook = { entries: cachedEntries };
            if (cache instanceof Map) cache.set(worldName, cachedBook);
            else if (cache && typeof cache === 'object') cache[worldName] = cachedBook;
            const samples = [];
            const snapshots = [];
            let active = true;
            const record = () => {
                samples.push(scroller.scrollTop);
                snapshots.push({ top: scroller.scrollTop, connected: list.isConnected,
                    currentList: document.getElementById('world_popup_entries_list') === list,
                    height: scroller.scrollHeight, rows: list.querySelectorAll('.world_entry[uid]').length });
            };
            const sample = () => {
                if (!active) return;
                record();
                requestAnimationFrame(sample);
            };
            const observer = new MutationObserver(record);
            observer.observe(list, { childList: true, subtree: true });
            scroller.addEventListener('scroll', record);
            sample();
            window.__groupToggleScrollAudit = { list, scroller, rows, samples, snapshots, observer, stop: () => { active = false; observer.disconnect(); } };
            return { maxScroll, scrollTop: scroller.scrollTop, rowCount: rows.length,
                cacheReady: cache instanceof Map ? cache.has(worldName) : Boolean(cache?.[worldName]),
                targetTop: targetRect.top, targetBottom: targetRect.bottom, scrollerTop: scroller.getBoundingClientRect().top };
        }, world);
        assert.equal(before.cacheReady, true, 'the editor cache must be present to exercise its refresh path');
        assert.ok(before.maxScroll > 100, `fixture needs a long scrollable page: ${JSON.stringify(before)}`);
        assert.ok(before.scrollTop > 0, `the test must start below the top: ${JSON.stringify(before)}`);
        assert.ok(before.rowCount >= 20, `the test must exercise a long current page: ${JSON.stringify(before)}`);
        assert.ok(before.targetTop >= before.scrollerTop && before.targetBottom <= before.scrollerTop + 360,
            `the toggled group switch must be visible before the test starts measuring: ${JSON.stringify(before)}`);

        await cdp.clickSelector('.weg-native-group-heading[data-group-id="scroll-test"] .weg-native-group-switch', { scroll: false });
        await waitForCondition(cdp, () => document.querySelector('.weg-native-group-heading[data-group-id="scroll-test"] .weg-native-group-count')?.textContent === '已开 0/50 条', 10000);
        await new Promise((resolve) => setTimeout(resolve, 100));

        const after = await cdp.evalFn(() => {
            const audit = window.__groupToggleScrollAudit;
            audit.stop();
            const currentRows = [...audit.list.querySelectorAll('.world_entry[uid]')];
            const liveList = document.getElementById('world_popup_entries_list');
            const liveRows = [...(liveList?.querySelectorAll('.world_entry[uid]') || [])];
            const switchMismatches = liveRows.filter((row) => {
                const control = row.querySelector('.killSwitch, [name="entryKillSwitch"]');
                if (!control) return true;
                const enabled = control.classList.contains('fa-toggle-on');
                return enabled !== (Number(row.getAttribute('uid')) < 40);
            }).length;
            return {
                start: audit.samples[0],
                end: audit.scroller.scrollTop,
                min: Math.min(...audit.samples),
                max: Math.max(...audit.samples),
                sameRows: audit.rows.length === currentRows.length && audit.rows.every((row, index) => row === currentRows[index]),
                enabled: liveRows.filter((row) => !row.classList.contains('disabledWIEntry')).length,
                oldListConnected: audit.list.isConnected,
                currentListIsSame: liveList === audit.list,
                currentRows: liveRows.length,
                switchMismatches,
                zeroSamples: audit.snapshots.filter((item) => item.top === 0).slice(0, 5),
            };
        });
        assert.equal(after.enabled, 40, 'the target group updates immediately while entries in the other group stay enabled');
        assert.equal(after.switchMismatches, 0, 'native enable controls must match each row disabled state');
        assert.equal(after.sameRows, true, `in-place synchronization must preserve the current entry nodes: ${JSON.stringify({ before, after })}`);
        assert.equal(after.end, before.scrollTop, `scrollTop must return unchanged: ${JSON.stringify({ before, after })}`);
        assert.equal(after.min, before.scrollTop, `scrollTop must not dip during the toggle: ${JSON.stringify({ before, after })}`);
        assert.equal(after.max, before.scrollTop, `scrollTop must not rise during the toggle: ${JSON.stringify({ before, after })}`);

        const fallbackBefore = await cdp.evalFn(() => {
            const list = document.getElementById('world_popup_entries_list');
            list.querySelector('.world_entry[uid="40"] [name="entryKillSwitch"]')?.remove();
            const lockSamples = [];
            const observer = new MutationObserver(() => lockSamples.push(list.style.getPropertyValue('min-height')));
            observer.observe(list, { childList: true, subtree: true });
            window.__groupToggleFallbackAudit = { list, lockSamples, observer };
            return { scrollTop: list.scrollTop, minHeight: list.style.getPropertyValue('min-height') };
        });
        assert.equal(fallbackBefore.minHeight, '', 'the list starts without a temporary height lock');
        await cdp.clickSelector('.weg-native-group-heading[data-group-id="scroll-test"] .weg-native-group-switch', { scroll: false });
        await waitForCondition(cdp, () => document.querySelector('.weg-native-group-heading[data-group-id="scroll-test"] .weg-native-group-count')?.textContent === '已开 50/50 条', 10000);
        const fallbackAfter = await cdp.evalFn(() => {
            const audit = window.__groupToggleFallbackAudit;
            audit.observer.disconnect();
            const list = document.getElementById('world_popup_entries_list');
            return { lockSeen: audit.lockSamples.some(Boolean), minHeight: list.style.getPropertyValue('min-height'),
                scrollTop: list.scrollTop, sameList: audit.list === list };
        });
        assert.equal(fallbackAfter.lockSeen, true, 'a required editor rebuild temporarily locks the list height');
        assert.equal(fallbackAfter.minHeight, '', 'the temporary height lock is removed after rendering');
        assert.equal(fallbackAfter.scrollTop, fallbackBefore.scrollTop, `fallback restores the saved scroll position: ${JSON.stringify({ fallbackBefore, fallbackAfter })}`);
        assert.equal(fallbackAfter.sameList, true, 'the host list container stays mounted during fallback');
    }, seed);
});
