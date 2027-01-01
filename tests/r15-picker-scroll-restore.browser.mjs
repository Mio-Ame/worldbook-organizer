import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = name => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

for (const [size, mode] of [[420, 'external'], [560, 'external'], [560, 'inline']]) test('R15 C2: restore before paint ' + mode + ' ' + size, { timeout: 60000 }, async t => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    const names = Array.from({ length: size }, (_, i) => '样本' + String(i).padStart(3, '0'));
    const seed = createDefaultSeed({
        characters: [{ avatar: 'char_0.png', name: '角色', data: { name: '角色', extensions: { world: '角色样本' } } }],
        characterId: 0, selected_world_info: [],
        worldbooks: Object.fromEntries(['角色样本', ...names].map(name => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true, rememberDropdownScroll: true,
            dropdownGroupFilterMode: mode, externalEditorGroupId: 'grp_1', showCharBooks: true, globalHiddenGroupIds: [], editorHiddenGroupIds: [],
            groups: [{ id: 'grp_1', name: '测试分组' }, { id: 'grp_2', name: '后组' }],
            assignments: Object.fromEntries(names.map((name, i) => [name, mode === 'inline' && i >= 260 ? 'grp_2' : 'grp_1'])),
        },
    });
    await resetAndBoot(cdp, base, { query: 'mobile=1', viewport: VIEWPORTS.mobile, seed });
    await waitForCondition(cdp, () => !!document.getElementById('wbo-mobile-editor-trigger'));
    const result = await cdp.evalFn(async size => {
        const prefix = '/scripts/extensions/third-party/worldbook-organizer/src/';
        const settings = (await import(prefix + 'host.js')).getSettings();
        const nf = await import(prefix + 'native-filter.js');
        const frame = () => new Promise(requestAnimationFrame);
        const q = selector => document.querySelector(selector);
        document.getElementById('WorldInfo').classList.remove('closedDrawer');
        const open = () => {
            q('#wbo-mobile-editor-trigger').click();
            return q('#wbo-mp-list');
        };
        const close = async () => {
            q('#wbo-mobile-picker-overlay').dispatchEvent(new Event('wbo:popover-close'));
            await frame();
        };
        const count = list => list.querySelectorAll('[data-mp-world^="样本"]').length;
        const drain = async list => {
            for (let i = 0; i < 60 && list.querySelector('template[data-wbo-tail]'); i++) await frame();
            await frame();
            if (count(list) !== size) throw Error('Unexpected row count ' + count(list));
        };
        let list = open();
        const budget = () => list.closest('[data-wbo-dropdown-mode="pills"]')
            ? list.querySelectorAll('[data-mp-world]').length : count(list);
        const cold = budget();
        await drain(list);
        const rowHeight = list.querySelector('.wbo-mp-row').getBoundingClientRect().height;
        const deep = Math.floor((list.scrollHeight - list.clientHeight) * 0.85);
        const samples = [];
        const longTasks = [];
        const observer = new PerformanceObserver(records => longTasks.push(...records.getEntries()));
        observer.observe({ type: 'longtask' });
        for (const [saved, input] of [[1407], [3108], [5999], [6000], [list.scrollHeight - list.clientHeight], [deep], [deep, 'scroll'], [deep, 'touch']]) {
            list.scrollTop = saved;
            const target = [...list.querySelectorAll('[data-mp-world]')].find(row=>row.getBoundingClientRect().top >= list.getBoundingClientRect().top);
            const identity = target.dataset.mpWorld;
            const priorTop = target.closest('.wbo-mp-row').getBoundingClientRect().top - list.getBoundingClientRect().top;
            await close();
            const startOpen = performance.now();
            list = open();
            const openMs = performance.now() - startOpen;
            const offsets = [];
            const first = () => list.querySelector('[data-mp-world="' + identity + '"]')?.closest('.wbo-mp-row');
            const initial = budget();
            const sync = list.scrollTop;
            const offset = () => first()?.getBoundingClientRect().top - list.getBoundingClientRect().top;
            offsets.push(offset());
            if (input === 'touch') list.dispatchEvent(new Event('touchstart', { bubbles: true }));
            if (input === 'scroll') {
                list.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true }));
                list.scrollTop = 120;
            }
            const tops = [];
            let firstFrame;
            do {
                await frame();
                if (!firstFrame) {
                    if (!list.clientHeight || !list.checkVisibility({ visibilityProperty: true, opacityProperty: true })) {
                        throw Error('picker invisible on first frame');
                    }
                    firstFrame = performance.now();
                }
                tops.push(list.scrollTop);
                offsets.push(offset());
                if (tops.length > 100) throw Error('row queue did not drain');
            } while (list.querySelector('template[data-wbo-tail]'));
            await frame();
            offsets.push(offset());
            if (count(list) !== size) throw Error('Unexpected row count ' + count(list));
            const long = longTasks.filter(e => e.startTime <= firstFrame && e.startTime + e.duration >= startOpen).map(e=>e.duration);
            samples.push({ saved, input, initial, sync, openMs, visibleMs: firstFrame - startOpen, long,
                identity, priorTop, offsets, tops, final: list.scrollTop });
        }
        list.scrollTop = deep;
        await close();
        list = open();
        const opening = list;
        const prior = opening.scrollTop;
        q('#wbo-mobile-picker-overlay').dispatchEvent(new Event('wbo:popover-close'));
        list = open();
        if (list === opening || Math.abs(list.scrollTop - prior) > 1) throw Error('stale reopen');
        await drain(list);
        if (Math.abs(list.scrollTop - deep) > 1) throw Error('lost deep anchor on quick reopen');
        list.scrollTop = 3108;
        const target = list.querySelectorAll('[data-mp-world^="样本"]')[89];
        const offset = row => row.closest('.wbo-mp-row').getBoundingClientRect().top - list.getBoundingClientRect().top;
        const before = offset(target);
        target.click();
        await frame();
        await frame();
        if (q('#wbo-mp-list')) throw Error('Selection did not close picker');
        list = open();
        const selected = () => list.querySelector('[data-mp-world="' + target.dataset.mpWorld + '"]');
        const anchor = { before, initial: count(list), sync: list.scrollTop, offset: selected() && offset(selected()) };
        await drain(list);
        anchor.final = list.scrollTop;
        await close();
        settings.rememberDropdownScroll = false;
        nf.applyAllNativeWorldFilters(nf._latestClassification, settings);
        list = open();
        const off = [budget(), list.scrollTop];
        await drain(list);
        off.push(list.scrollTop);
        await close();
        observer.disconnect();
        return { cold, rowHeight, deep, samples, anchor, off };
    },size);
    console.log(JSON.stringify({ mode, size, ...result }));
    assert.equal(result.cold, 24);
    for (const sample of result.samples) {
        const { saved, input, initial, sync, tops, final } = sample;
        assert.ok(initial > 24 && initial <= 180);
        assert.deepEqual(sample.long, []);
        assert.ok(sample.openMs < 50);
        const expected = input === 'scroll' ? 120 : sync;
        if (input) {
            assert.ok(tops.every(top => top === expected));
            assert.equal(final, expected);
        } else {
            assert.ok(sample.offsets.length > 1 && sample.offsets.every(v => Number.isFinite(v) && Math.abs(v - sample.priorTop) <= 1));
            assert.ok(Math.abs(final - saved) <= 1);
        }
    }
    assert.ok(result.anchor.initial >= 90 && result.anchor.initial <= 180);
    assert.equal(result.anchor.sync, 3108);
    assert.equal(result.anchor.final, 3108);
    assert.equal(result.anchor.offset, result.anchor.before);
    assert.deepEqual(result.off, [24, 0, 0]);
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    assert.deepEqual(cdp.getErrors().consoleErrors, []);
});
