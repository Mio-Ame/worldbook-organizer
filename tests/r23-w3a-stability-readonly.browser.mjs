import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const suite = process.env.WBO_E2E_SUITE;
const enabled = process.env.WBO_W3A_BROWSER === '1';
const load = name => import(pathToFileURL(resolve(suite, 'lib', name)).href);

test('R23 W3a native drawer, manager, entry grouping and foreground stability', { skip: !enabled, timeout: 60000 }, async () => {
    const { createMockStServer, PLUGIN_REPO_DIR } = await load('mock-server.mjs');
    assert.equal(resolve(PLUGIN_REPO_DIR), resolve(import.meta.dirname, '..'), 'fixture must serve this checkout');
    const { launchEdgeCdp, VIEWPORTS, sleep } = await load('cdp.mjs');
    const { getServerState, openManager, resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
    const { makeEntry, makeBook, createDefaultSeed } = await import('./entry-groups-fixtures.mjs');
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const seed = createDefaultSeed({
            characters: ['a', 'b'].map(name => ({ name, avatar: name + '.png', data: { name, extensions: {} } })),
            characterId: 0, selected_world_info: [],
            worldbooks: {
                A: makeBook([makeEntry(0, { comment: 'plain', content: 'editable' }),
                    makeEntry(1, { comment: 'ACU-[scope]-总结条目1', content: '<b>read only</b>' }),
                    makeEntry(2, { comment: 'other', content: 'second' })]),
                B: makeBook([makeEntry(0, { comment: 'flat' })]),
            },
            pluginSettings: { autoScanNewCharacters: false, syncGreetingTags: false, groups: [], assignments: {} },
            extraPluginSettingsKey: { worldbook_entry_groups: { nativeGroupingActive: true,
                books: { A: { groups: [{ id: 'g', name: 'First' }, { id: 'h', name: 'Second' }],
                    assignments: { 0: 'g', 2: 'h' } } } } },
        });
        const wait = predicate => waitForCondition(cdp, predicate);
        const click = selector => cdp.clickSelector(selector);
        await resetAndBoot(cdp, url, { seed, viewport: VIEWPORTS.mobile });
        await cdp.evalFn(() => {
            window.AutoCardUpdaterAPI = { exportTableAsJson() {}, importTableAsJson() {}, updateCell() {}, syncWorldbookEntries() {} };
            const select = document.getElementById('world_editor_select');
            const item = [...select.options].find(option => option.textContent === 'A');
            window.jQuery(select).val(item.value).trigger('change');
        });
        await wait(() => !!document.querySelector('.world_entry[uid="1"][data-weg-readonly="true"]'));
        assert.deepEqual(await cdp.evalFn(() => {
            const head = document.querySelector('.weg-native-group-heading[data-group-id="g"]');
            const local = head.querySelector('.weg-native-group-disclosure span').firstChild;
            const outside = document.querySelector('.world_entry[uid="0"] .we-title').firstChild;
            const selection = window.getSelection();
            const touch = () => head.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true }));
            selection.setBaseAndExtent(local, 0, local, 2);
            const passive = touch();
            const cleared = !selection.rangeCount;
            selection.setBaseAndExtent(outside, 0, local, 2);
            touch();
            const kept = selection.anchorNode === outside && selection.focusNode === local;
            selection.removeAllRanges();
            const row = document.querySelector('.world_entry[uid="1"]');
            let writes = 0;
            for (const event of ['input', 'change', 'dragstart']) {
                row.addEventListener(event, () => writes++);
                row.dispatchEvent(new Event(event, { bubbles: true, cancelable: true }));
            }
            return { cleared, kept, passive, writes };
        }), { cleared: true, kept: true, passive: true, writes: 0 });

        await openManager(cdp);
        await click('[data-book="B"] .wbo-book-main');
        await wait(() => !!document.querySelector('[data-book="B"] .wbo-acc-list:not([hidden]) [data-acc-toggle]'));
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('[data-book="B"] [data-weg-preview-group]').length), 0);
        await click('[data-book="B"] .wbo-book-main');
        await click('[data-book="A"] .wbo-book-main');
        await wait(() => !!document.querySelector('[data-weg-preview-group="g"]'));
        await click('[data-weg-preview-group="g"]');
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-acc-uid="0"]').getClientRects().length), 0);
        await click('[data-weg-preview-group="g"]');
        await click('.wbo-book-preview [data-weg-read-uid="1"]');
        await wait(() => document.querySelector('[data-weg-read-body]')?.textContent === '<b>read only</b>');
        assert.equal(await cdp.evalFn(() => {
            const row = document.querySelector('.wbo-book-preview [data-weg-readonly]');
            return row.querySelectorAll('input,textarea,b,[data-acc-toggle],[data-acc-enable],[data-acc-drag-handle]').length;
        }), 0);
        await cdp.evalFn(() => {
            const fake = document.createElement('input');
            fake.className = 'wbo-acc-toggle-enable';
            fake.dataset.accEnable = '1';
            document.querySelector('[data-acc-uid="0"]').append(fake);
            fake.dispatchEvent(new Event('change', { bubbles: true }));
            fake.remove();
        });
        await cdp.evalFn(() => {
            const search = document.querySelector('.wbo-acc-search');
            search.value = 'plain';
            search.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await wait(() => !document.querySelector('[data-weg-preview-group="h"]') && !!document.querySelector('[data-weg-preview-group="g"]'));
        await cdp.evalFn(() => {
            const search = document.querySelector('.wbo-acc-search');
            search.value = '';
            search.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await wait(() => !!document.querySelector('[data-weg-preview-group="h"]'));
        await click('[data-acc-toggle="0"]');
        await wait(() => !!document.querySelector('[data-acc-field="content"]'));
        await cdp.evalFn(() => {
            const input = window.testDraft = document.querySelector('[data-acc-field="content"]');
            input.value = 'local draft';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await click('[data-acc-extra="open-entry-groups"]');
        await wait(() => !!document.querySelector('[data-weg-db-collapse="db-summary"]'));
        await click('[data-weg-db-collapse="db-summary"]');
        await click('#weg-body [data-weg-read-uid="1"]');
        await wait(() => document.querySelector('#weg-body [data-weg-read-body]')?.textContent === '<b>read only</b>');
        assert.equal(await cdp.evalFn(() => {
            const row = document.querySelector('#weg-body [data-weg-readonly="true"]');
            const count = row.querySelectorAll('[data-weg-entry-row],[data-weg-entry-toggle],[data-weg-entry-menu],[data-weg-entry-drag]').length;
            for (const field of ['toggle', 'menu', 'drag', 'row']) {
                const forged = document.createElement('button');
                forged.setAttribute('data-weg-entry-' + field, '1');
                row.append(forged);
                forged.click();
                forged.dispatchEvent(new Event('pointerdown', { bubbles: true }));
                forged.remove();
            }
            return count;
        }), 0);
        await click('#weg-body [data-weg-entry-row="0"]');
        await wait(() => !!document.querySelector('[data-weg-acc-field="content"]'));
        await cdp.evalFn(() => {
            const input = window.testGroupDraft = document.querySelector('[data-weg-acc-field="content"]');
            input.value = 'group draft';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await sleep(350);
        const frames = await cdp.evalFn(async () => {
            const reads = [];
            let timer;
            const watchdog = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('First rAF failed: ' + document.visibilityState)), 1800); });
            const patches = [];
            let phase = 0;
            for (const [object, key] of [[window, 'getComputedStyle'], [Element.prototype, 'getClientRects'], [Element.prototype, 'getBoundingClientRect']]) {
                const old = object[key];
                object[key] = function (...args) {
                    reads.push([phase, key, new Error().stack.split('\n')[2]]);
                    return old.apply(this, args);
                };
                patches.push(() => { object[key] = old; });
            }
            window.testVisibility = hidden => {
                Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
                document.dispatchEvent(new Event('visibilitychange'));
            };
            try {
                window.testVisibility(true);
                reads.length = 0;
                window.testVisibility(false);
                window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
                phase = 1;
                await Promise.race([new Promise(resolve => requestAnimationFrame(resolve)), watchdog]);
                return reads;
            } finally { clearTimeout(timer); patches.forEach(restore => restore()); }
        });
        console.log('First-frame layout/style calls:', frames.length);
        assert.deepEqual(frames, []);
        await sleep(400);
        assert.deepEqual(await cdp.evalFn(() => [window.testDraft, window.testGroupDraft].map(el => [el.isConnected, el.value])),
            [[true, 'local draft'], [true, 'group draft']]);
        assert.equal((await getServerState(url)).metrics.worldEditCalls.length, 0);
        await cdp.evalFn(() => {
            window.testVisibility(true);
            window.SillyTavern.getContext().characterId = 1;
            window.testVisibility(false);
        });
        await wait(() => !window.testDraft.isConnected);
        await cdp.evalFn(async () => {
            const gate = await import('/scripts/extensions/third-party/worldbook-organizer/src/entry-groups/feature-gate.js');
            window.SillyTavern.getContext().extensionSettings.worldbook_organizer.entryGroupsEnabled = false;
            await gate.syncEntryGroupingFeatureGate();
        });
        await click('[data-book="A"] .wbo-book-main');
        await wait(() => !!document.querySelector('[data-book="A"] [data-acc-toggle="0"]'));
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('.wbo-book-preview [data-weg-preview-group],.wbo-book-preview [data-weg-readonly]').length), 0);
        await cdp.evalFn(() => {
            const names = window.__ST_HOST_RUNTIME__.world_names;
            names[names.indexOf('A')] = 'C';
            window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        });
        await wait(() => !document.querySelector('[data-book="A"]') && !!document.querySelector('[data-book="C"]'));
        await click('[data-book="B"] .wbo-book-main');
        await wait(() => !!document.querySelector('[data-book="B"] [data-acc-toggle]'));
        await cdp.evalFn(() => {
            window.testVisibility(true);
            const names = window.__ST_HOST_RUNTIME__.world_names;
            names.splice(names.indexOf('B'), 1);
            window.testVisibility(false);
        });
        await wait(() => !document.querySelector('[data-book="B"]') && !!document.querySelector('[data-book="C"]'));
        await cdp.evalFn(async () => {
            const plugin = await import('/scripts/extensions/third-party/worldbook-organizer/index.js');
            window.testVisibility(true);
            window.testVisibility(false);
            plugin.onDisable();
        });
        await sleep(150);
        assert.equal(await cdp.evalFn(() => document.querySelectorAll('#wbo-manager-overlay,#weg-modal-backdrop').length), 0);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});
