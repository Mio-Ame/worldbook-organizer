import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = (name) => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');

test('third-party current book picker groups exact option values and keeps a single host change', async (t) => {
    const assignments = { 甲书: 'first', '乙书  （未启用）': 'first', 丙书: 'second', 丁书: 'second' };
    const server = createMockStServer();
    const baseUrl = await server.start();
    t.after(() => server.stop());
    const candidate = resolve(process.env.WBO_C_PLUGIN_DIR || '.');
    for (const file of [
        'src/native-filter.js',
        'src/native-filter/foreign-book-jump.js',
        'src/native-filter/grouped-select-control.js',
    ]) {
        const response = await fetch(baseUrl + '/scripts/extensions/third-party/worldbook-organizer/' + file);
        assert.ok(response.ok, 'fixture must serve ' + file);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(resolve(candidate, file)),
            'fixture must serve the candidate version of ' + file);
    }
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    await resetAndBoot(cdp, baseUrl, { viewport: VIEWPORTS.mobile, seed: createDefaultSeed({
        characters: [], selected_world_info: [],
        worldbooks: Object.fromEntries(Object.keys(assignments).map(name => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, foreignDropdownBar: true, foreignDropdownBarMigrated: true,
            assignments, groups: [{ id: 'first', name: '首组' }, { id: 'second', name: '次组' }],
        },
    }) });
    await cdp.evalFn((names) => {
        const dock = document.createElement('aside');
        dock.id = 'book-fixture';
        dock.setAttribute('role', 'dialog');
        dock.setAttribute('aria-label', '角色档案与世界书一体页');
        dock.style.cssText = 'position:fixed;top:54px;left:0;right:0;width:100vw;max-height:calc(100dvh - 64px);z-index:3053;display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box';
        const body = document.createElement('div');
        body.style.cssText = 'min-height:0;overflow:auto;padding:12px';
        const row = document.createElement('div');
        row.className = 'fixture-active-books-row';
        const decoy = document.createElement('select');
        decoy.className = 'fixture-chat-world-select fixture-book-jump-select-lookalike';
        decoy.add(new Option('当前查看：甲书', '甲书'));
        decoy.add(new Option('绑定聊天世界书', '乙书'));
        row.append(decoy);
        body.append(row);
        dock.append(body);
        document.addEventListener('pointerdown', event => {
            if (!dock.hidden && !dock.contains(event.target)) dock.hidden = true;
        }, true);
        window.bookChanges = [];
        window.selectChanges = 0;
        window.renderBookJump = (current) => {
            row.querySelector('select.fixture-book-jump-select')?.remove();
            const select = document.createElement('select');
            select.className = 'fixture-book-jump-select';
            select.add(new Option('当前查看：' + current, current));
            const hostGroup = document.createElement('optgroup');
            hostGroup.label = '宿主分组';
            for (const name of names.filter(name => name !== current)) {
                hostGroup.append(new Option(name + (name === '丙书' ? '（生效中）' : '（未启用）'), name));
            }
            select.append(hostGroup);
            select.addEventListener('change', () => {
                window.selectChanges++;
                if (!select.value || select.value === current) return;
                window.bookChanges.push(select.value);
                window.renderBookJump(select.value);
            });
            row.append(select);
        };
        window.renderBookJump('甲书');
        document.body.append(dock);
    }, Object.keys(assignments));

    const trigger = '#book-fixture .wbo-popup-select-trigger';
    const picker = '#book-fixture .wbo-mp-popover';
    await waitForCondition(cdp, () => !!document.querySelector('#book-fixture .wbo-popup-select-trigger'));
    await cdp.evalFn(() => {
        window.measureBookControl = (selector) => {
            const element = document.querySelector(selector);
            const { x, y, width, height, right, bottom } = element.getBoundingClientRect();
            const points = [1, 0.5, height - 1].map((offset, index) =>
                document.elementFromPoint(x + width / 2, y + (index === 1 ? offset * height : offset)));
            return { x, y, width, height, inViewport: x >= 0 && y >= 0 && right <= innerWidth && bottom <= innerHeight,
                hit: points.every(point => point === element || element.contains(point)) };
        };
    });
    const triggerBox = await cdp.evalFn(selector => window.measureBookControl(selector), trigger);
    await cdp.clickSelector(trigger);
    const geometry = await cdp.evalFn(async () => {
        await new Promise(requestAnimationFrame);
        return ['.wbo-mp-pills-row', '[data-pop-toggle]'].map(selector => window.measureBookControl('#book-fixture ' + selector));
    });
    assert.ok([triggerBox, ...geometry].every(box => box.width > 0 && box.height > 0 && box.inViewport && box.hit),
        JSON.stringify({ triggerBox, geometry }));
    const firstFrame = await cdp.evalFn(() => ({
        triggers: document.querySelectorAll('#book-fixture .wbo-popup-select-trigger').length,
        pills: document.querySelectorAll('#book-fixture [data-pop-pill]').length,
        heads: document.querySelectorAll('#book-fixture [data-pop-toggle]').length,
        clear: document.querySelectorAll('#book-fixture #wbo-pop-clear').length,
        decoyHidden: document.querySelector('.fixture-chat-world-select').classList.contains('wbo-mobile-select-hidden'),
    }));
    assert.equal(firstFrame.triggers, 1);
    assert.ok(firstFrame.pills >= 2);
    assert.ok(firstFrame.heads >= 2);
    assert.equal(firstFrame.clear, 0);
    assert.equal(firstFrame.decoyHidden, false);
    const statuses = await cdp.evalFn(() => [...document.querySelectorAll('#book-fixture [data-pop-val]')].map(button => {
        const badge = button.closest('.wbo-mp-row').querySelector('.wbo-s2-badge');
        return [button.dataset.popVal, badge?.textContent || '', Boolean(badge?.getClientRects().length)];
    }));
    assert.ok(statuses.some(([value, status, visible]) => value === '丙书' && status === '生效中' && visible));
    assert.ok(statuses.some(([value, status, visible]) => value === '乙书  （未启用）' && status === '未启用' && visible));
    assert.deepEqual(statuses.find(([value]) => value === '甲书'), ['甲书', '', false]);
    await cdp.clickSelector(picker + ' [data-pop-pill="first"]');
    const isolated = await cdp.evalFn(() => ({
        heads: document.querySelectorAll('#book-fixture [data-pop-toggle]').length,
        count: Number(document.querySelector('#book-fixture .wbo-group-count').textContent),
        rows: document.querySelectorAll('#book-fixture [data-pop-val]').length,
        pin: !!document.querySelector('#book-fixture [data-pop-pin="乙书  （未启用）"]'),
    }));
    assert.deepEqual(isolated, { heads: 1, count: 2, rows: 2, pin: true });
    await cdp.clickSelector(picker + ' [data-pop-toggle="first"]');
    assert.deepEqual(await cdp.evalFn(() => [
        document.querySelector('#book-fixture [data-pop-toggle="first"]').getAttribute('aria-expanded'),
        document.querySelectorAll('#book-fixture [data-pop-val]').length,
    ]), ['false', 0]);
    await cdp.clickSelector(picker + ' [data-pop-toggle="first"]');
    await cdp.clickSelector(picker + ' [data-pop-pin="乙书  （未启用）"]');
    assert.deepEqual(await cdp.evalFn(() => [window.bookChanges, window.selectChanges]), [[], 0]);
    await cdp.evalFn(() => {
        const search = document.querySelector('#book-fixture #wbo-pop-search');
        search.value = '乙书';
        search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await waitForCondition(cdp, () => document.querySelectorAll('#book-fixture [data-pop-val]').length === 1);
    assert.equal(await cdp.evalFn(() => document.querySelectorAll('#book-fixture [data-pop-toggle]').length), 0);
    assert.equal(await cdp.evalFn(() => document.querySelector('#book-fixture .wbo-mp-pills-row').getClientRects().length), 0);
    await cdp.clickSelector(picker + ' [data-pop-val="乙书  （未启用）"]');
    await waitForCondition(cdp, () => document.querySelectorAll('#book-fixture .wbo-popup-select-trigger').length === 1
        && !document.querySelector('.wbo-mp-backdrop'));
    assert.deepEqual(await cdp.evalFn(() => [window.bookChanges, window.selectChanges]), [['乙书  （未启用）'], 1]);
    await cdp.clickSelector(trigger);
    const settingToggle = await cdp.evalFn(async () => {
        const native = await import('/scripts/extensions/third-party/worldbook-organizer/src/native-filter.js');
        const settings = native._latestSettings;
        native.applyAllNativeWorldFilters(native._latestClassification, { ...settings, foreignDropdownBar: false });
        const off = {
            overlays: document.querySelectorAll('.wbo-mp-backdrop').length,
            triggers: document.querySelectorAll('#book-fixture .wbo-popup-select-trigger').length,
            selectVisible: document.querySelector('.fixture-book-jump-select').getClientRects().length === 1,
        };
        native.applyAllNativeWorldFilters(native._latestClassification, settings);
        return { off, on: document.querySelectorAll('#book-fixture .wbo-popup-select-trigger').length };
    });
    assert.deepEqual(settingToggle, { off: { overlays: 0, triggers: 0, selectVisible: true }, on: 1 });
    await cdp.clickSelector(trigger);
    await cdp.evalFn(() => { document.querySelector('.fixture-book-jump-select').disabled = true; });
    await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-backdrop')
        && !document.querySelector('#book-fixture .wbo-popup-select-trigger'));
    await cdp.evalFn(() => { document.querySelector('.fixture-book-jump-select').disabled = false; });
    await waitForCondition(cdp, () => !!document.querySelector('#book-fixture .wbo-popup-select-trigger'));
    await cdp.clickSelector(trigger);
    await cdp.evalFn(() => { document.querySelector('#book-fixture').hidden = true; });
    await waitForCondition(cdp, () => !document.querySelector('.wbo-mp-backdrop')
        && !document.querySelector('#book-fixture .wbo-popup-select-trigger'));
    t.diagnostic(JSON.stringify({ firstFrame, triggerBox, geometry, statuses, isolated, settingToggle, changeEvents: 1, closeResidue: 0 }));
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
});
