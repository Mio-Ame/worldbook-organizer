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

test('R16 C-0: only the intended book may trigger a host change', { timeout: 60000 }, async t => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    const names = Array.from({ length: 2 }, (_, i) => '样本' + String(i).padStart(3, '0'));
    const seed = createDefaultSeed({
        characters: [{ avatar: 'char_0.png', name: '角色', data: { name: '角色', extensions: { world: '角色样本' } } }],
        characterId: 0, selected_world_info: [],
        worldbooks: Object.fromEntries(['角色样本', ...names].map(name => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true, rememberDropdownScroll: true,
            dropdownGroupFilterMode: 'external', externalEditorGroupId: 'grp_1', showCharBooks: true, globalHiddenGroupIds: [], editorHiddenGroupIds: [],
            groups: [{ id: 'grp_1', name: '测试分组' }],
            assignments: Object.fromEntries(names.map(name => [name, 'grp_1'])),
        },
    });
    await resetAndBoot(cdp, base, { query: 'mobile=1', viewport: VIEWPORTS.mobile, seed });
    await waitForCondition(cdp, () => !!document.getElementById('wbo-mobile-editor-trigger'));
    const result = await cdp.evalFn(async () => {
        const prefix = '/scripts/extensions/third-party/worldbook-organizer/src/';
        const { world_names: live } = await import('/scripts/world-info.js');
        const { _diag } = await import(prefix + 'native-filter/runtime-state.js');
        const q = selector => document.querySelector(selector);
        const select = q('#world_editor_select');
        const frame = () => new Promise(requestAnimationFrame);
        const settle = async () => { await frame(); await frame(); };
        const names = live.slice();
        const [, a, b] = names;
        const changes = [];
        const cases = {};
        globalThis.__WBO_DIAG_CAPTURE__ = true;
        q('#WorldInfo').classList.remove('closedDrawer');
        globalThis.jQuery(select).on('change.identity', () => {
            const item = select.selectedOptions[0];
            changes.push([select.value === '' ? null : live[Number(select.value)], item?.value ? item.text : null]);
        });
        const close = () => q('#wbo-mobile-picker-overlay')?.dispatchEvent(new Event('wbo:popover-close'));
        const open = () => q('#wbo-mobile-editor-trigger').click();
        const button = name => q('[data-mp-world="' + name + '"]');
        const choose = name => { open(); button(name).click(); };
        const snapshot = async key => {
            await settle();
            cases[key] = { changes: changes.splice(0), selected: select.selectedOptions[0]?.text };
            close();
            const selected = select.selectedOptions[0]?.text;
            live.splice(0, live.length, ...names);
            select.replaceChildren(new Option('请选择', ''), ...names.map((name, i) => new Option(name, String(i))));
            select.value = names.includes(selected) ? String(names.indexOf(selected)) : '';
            await settle();
        };
        choose(b);
        await snapshot('stable');
        choose(a);
        [live[1], live[2]] = [b, a];
        await snapshot('reorder');
        choose(b);
        await snapshot('reset');
        choose(a);
        live.splice(1, 1);
        await snapshot('deleted');
        choose(a);
        select.selectedOptions[0].text = '替换样本';
        await snapshot('renamed');
        choose(a);
        live.push(a);
        await snapshot('ambiguous');
        choose(a);
        open();
        await snapshot('reopen');
        choose(a);
        choose(b);
        await snapshot('latest');
        open();
        q('#wbo-mp-clear').click();
        await snapshot('clear');
        for (const native of [true, false]) {
            open();
            const row = button(native ? a : b).closest('.wbo-mp-row');
            const rect = row.getBoundingClientRect();
            const opts = { bubbles: true, pointerType: 'touch', pointerId: native ? 7 : 8,
                button: 0, isPrimary: true, clientX: rect.left + 1, clientY: rect.top + rect.height / 2 };
            row.dispatchEvent(new PointerEvent('pointerdown', opts));
            await new Promise(resolve => setTimeout(resolve, 38));
            row.dispatchEvent(new PointerEvent('pointerup', opts));
            if (native) row.dispatchEvent(new PointerEvent('click', { ...opts, detail: 1 }));
            await new Promise(resolve => setTimeout(resolve, 110));
            await snapshot(native ? 'edgeNative' : 'edgeFallback');
        }
        return { a, b, cases, records: _diag.pickerGestures };
    });
    const { a, b, cases, records } = result;
    console.log('G#25 change counts', Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, v.changes.length])));
    const expected = { stable: b, reorder: a, reset: b, deleted: undefined, renamed: undefined,
        ambiguous: undefined, reopen: a, latest: b, clear: null, edgeNative: a, edgeFallback: b };
    for (const [key, name] of Object.entries(expected)) {
        assert.deepEqual(cases[key].changes, name === undefined ? [] : [[name, name]], key);
    }
    assert.equal(cases.deleted.selected, b);
    assert.ok(records.some(r => r.identity === 'relocated'));
    assert.ok(records.some(r => r.ticket === 'stale' && r.changes === 0));
    assert.ok(records.every(r => r.changes <= 1));
    assert.ok(records.filter(r => r.generation).every(r => r.path && r.identity));
    for (const name of [a, b]) assert.ok(!JSON.stringify(records).includes(name));
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    assert.deepEqual(cdp.getErrors().consoleErrors, []);
});
