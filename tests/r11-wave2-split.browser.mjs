import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = (file) => import(pathToFileURL(resolve(suite, 'lib', file)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { launchEdgeCdp, VIEWPORTS } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition } = await load('assert-helpers.mjs');
const plugin = '/scripts/extensions/third-party/worldbook-organizer/';

test('mobile split editor keeps two books independent and only explicit successful save writes', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const worldbooks = Object.fromEntries(['A', 'B'].map(name => [name, { entries:
            Object.fromEntries([0, 1].map(uid => [uid, { uid, comment: name + uid, content: (name + uid + '\n').repeat(200),
                key: ['keep'], order: 53, displayIndex: uid }])) }]));
        await resetAndBoot(cdp, url, { viewport: VIEWPORTS.mobile, seed: createDefaultSeed({ worldbooks }) });
        await cdp.evalFn(async path => {
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            openWorldbookStitchModal({ stack: true, leftBook: 'A', rightBook: 'B' });
        }, plugin);
        const click = selector => cdp.evalFn(s => document.querySelector(s).click(), selector);
        const wait = fn => waitForCondition(cdp, fn);
        const open = async () => {
            if (!await cdp.evalFn(() => !!document.querySelector('[data-ie-fullscreen="left"]'))) {
                await click('[data-toggle-expand="left"][data-uid="0"]');
            }
            await click('[data-ie-fullscreen="left"][data-uid="0"]');
            await wait(() => !!document.querySelector('[data-split-textarea]'));
        };
        await wait(() => document.querySelector('[data-toggle-expand="left"]') && !!document.querySelector('[data-toggle-expand="right"]'));
        await click('[data-toggle-expand="left"][data-uid="0"]');
        await wait(() => !!document.querySelector('[data-ie-fullscreen="left"]'));
        await cdp.evalFn(() => {
            const active = new Map();
            for (const [idx, target] of [visualViewport, window, document].entries()) {
                const add = target.addEventListener.bind(target), remove = target.removeEventListener.bind(target);
                const group = (type, opt) => {
                    const key = [idx, type, Boolean(opt === true || opt?.capture)].join('/');
                    if (!active.has(key)) active.set(key, new Set());
                    return active.get(key);
                };
                target.addEventListener = (t, f, opt) => { group(t, opt).add(f); add(t, f, opt); };
                target.removeEventListener = (t, f, opt) => { group(t, opt).delete(f); remove(t, f, opt); };
            }
            window.splitListeners = () => [...active].filter(([, fs]) => fs.size).map(([k, fs]) => [k, [...fs].map(f => String(f).slice(0, 120))]);
        });
        for (let i = 0; i < 3; i++) {
            await open();
            assert.deepEqual(await cdp.evalFn(() => {
                const p = document.querySelector('[data-split-textarea]');
                return [p.hidden, document.activeElement.tagName === 'TEXTAREA', p.value];
            }), [true, false, '']);
            await click('[data-fse-close]');
            await wait(() => !document.querySelector('.wbo-split-editor'));
            assert.deepEqual(await cdp.evalFn(() => window.splitListeners()), []);
        }
        await click('[data-toggle-multi-all]');
        await wait(() => !!document.querySelector('[data-entry-check="right"]'));
        await click('[data-entry-check="right"][value="0"]');
        await open();
        const geometry = await cdp.evalFn(async () => {
            const root = document.querySelector('.wbo-split-editor');
            const q = s => root.querySelector(s);
            const a = q('[data-fse-textarea]'), b = q('[data-split-textarea]');
            const rect = el => el.getBoundingClientRect();
            const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            await frame();
            const measure = () => [rect(root).top, rect(root).bottom, rect(a).height, rect(b).height,
                rect(q('[data-fse-apply]')).bottom, ...[...root.querySelectorAll('[data-split-side]')].map(el => rect(el).height)];
            const initial = measure();
            a.focus({ preventScroll: true });
            a.scrollTop = 88;
            const independent = a.scrollTop > 0 && b.scrollTop === 0;
            b.scrollTop = 160;
            const scrolling = independent && a.scrollTop === 88 && b.scrollTop === 160;
            Object.defineProperty(visualViewport, 'height', { configurable: true, value: 405 });
            Object.defineProperty(visualViewport, 'offsetTop', { configurable: true, value: 15 });
            visualViewport.dispatchEvent(new Event('resize'));
            await frame();
            const compact = measure();
            delete visualViewport.height;
            delete visualViewport.offsetTop;
            visualViewport.dispatchEvent(new Event('scroll'));
            await frame();
            return { initial, compact, scrolling, peer: b.value.slice(0, 2), width: innerWidth, height: innerHeight };
        });
        console.log('split viewport', geometry);
        assert.equal(geometry.peer, 'B0');
        assert.ok(geometry.scrolling);
        for (const [g, top, end] of [[geometry.initial, 0, geometry.height], [geometry.compact, 15, 420]]) {
            assert.ok(g[0] >= top - 1 && g[1] <= end + 1 && g[4] <= end + 1 && Math.min(g[2], g[3]) >= 48);
            assert.ok(Math.abs(g[5] - g[6]) <= 1);
        }
        const themes = await cdp.evalFn(async path => {
            const { syncLiquidStyleSheets } = await import(path + 'src/liquid-styles.js');
            const sheets = await syncLiquidStyleSheets(true);
            if (!sheets.every(Boolean)) throw Error('Missing liquid styles');
            const root = document.querySelector('.wbo-split-editor');
            const variants = [
                ['classic', 'ink', 'warm', 'sakura', 'mist-blue', 'sage-green', 'host'],
                ['paper', 'frost', 'glacier', 'sage', 'sakura', 'custom', 'host'],
            ];
            let count = 0;
            for (const [liquid, names] of variants.entries()) for (const name of names) for (const dark of [true, false]) {
                root.classList.toggle('wbo-theme-dark', dark);
                root.classList.toggle('wbo-theme-light', !dark);
                root.classList.toggle('wbo-ui-liquid', !!liquid);
                root.dataset.wboPalette = liquid && name !== 'host' ? 'classic' : name;
                root.dataset.wboLiquidPalette = liquid ? name : '';
                const [a, b] = [...root.querySelectorAll('[data-split-side]')].map(el => el.getBoundingClientRect());
                const heads = [...root.querySelectorAll('.wbo-split-head')];
                if (Math.abs(a.height - b.height) > 1 || heads.some(el => el.scrollWidth > el.clientWidth + 1)
                    || root.querySelector('[data-fse-apply]').getBoundingClientRect().bottom > innerHeight + 1) {
                    throw Error([liquid, name, dark].join('/'));
                }
                count++;
            }
            return count;
        }, plugin);
        assert.equal(themes, 28);
        const edited = await cdp.evalFn(async () => {
            const q = s => document.querySelector(s);
            const a = q('[data-fse-textarea]'), b = q('[data-split-textarea]');
            const change = (el, val, type = 'input') => {
                el.value = val;
                el.dispatchEvent(new Event(type, { bubbles: true }));
            };
            a.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
            change(a, '合成');
            q('[data-fse-apply]').click();
            a.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
            change(a, '合成完毕');
            change(b, '对照');
            const select = q('.wbo-split-head select');
            change(select, '1', 'change');
            q('[data-wbo-confirm-cancel]').click();
            await Promise.resolve();
            if (select.value !== '0' || b.value !== '对照') throw Error('cancel lost current peer');
            change(select, '1', 'change');
            q('[data-wbo-confirm-ok]').click();
            await Promise.resolve();
            const other = b.value.slice(0, 2);
            change(select, '0', 'change');
            const toggles = [];
            for (const btn of document.querySelectorAll('.wbo-split-head button')) {
                btn.click();
                toggles.push(document.querySelectorAll('[data-split-side]:not([hidden])').length);
                btn.click();
            }
            return [a === q('[data-fse-textarea]'), b === q('[data-split-textarea]'), a.value, b.value, other, toggles];
        });
        assert.deepEqual(edited, [true, true, '合成完毕', '对照', 'B1', [1, 1]]);
        await click('[data-wbo-editor-footer] [data-editor-back]');
        await click('[data-wbo-confirm-cancel]');
        assert.equal(await cdp.evalFn(() => document.querySelector('[data-split-textarea]').value), '对照');
        await click('[data-fse-close]');
        await click('[data-wbo-confirm-ok]');
        await wait(() => !document.querySelector('.wbo-split-editor'));
        await open();
        assert.deepEqual(await cdp.evalFn(() => [...document.querySelectorAll('.wbo-split-editor textarea')].map(el => el.value)),
            ['合成完毕', '对照']);
        await click('[data-wbo-editor-footer] [data-editor-save]');
        await wait(() => !document.querySelector('.wbo-split-editor') && !!document.querySelector('[data-save-draft="right"]'));
        const writes = () => server.getStateSnapshot().metrics.worldEditCalls.length;
        assert.equal(writes(), 0);
        await cdp.evalFn(() => {
            const fetch = window.fetch;
            window.fetch = function (input, ...args) {
                if (String(input?.url ?? input).includes('/api/worldinfo/edit')) {
                    window.fetch = fetch;
                    window.failedSave = true;
                    return Promise.resolve(new Response('{}', { status: 500 }));
                }
                return fetch.call(this, input, ...args);
            };
        });
        await click('[data-save-draft="left"]');
        await wait(() => window.failedSave && !!document.querySelector('[data-save-draft="left"]:not(:disabled)'));
        assert.equal(writes(), 0);
        await click('[data-save-draft="left"]');
        await wait(() => !document.querySelector('[data-save-draft="left"]'));
        assert.equal(writes(), 1);
        const saved = server.getStateSnapshot().worldbooks;
        assert.equal(saved.A.entries[0].content, '合成完毕');
        assert.deepEqual(saved.A.entries[0].key, ['keep']);
        assert.equal(saved.A.entries[0].order, 53);
        assert.equal(saved.B.entries[0].content, worldbooks.B.entries[0].content);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('same book mirrors identical UID, edits a distinct UID and retains both after keep and reopen', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const entries = { 0: { uid: 0, comment: 'first', content: 'a' }, 1: { uid: 1, comment: 'second', content: 'b' } };
        await resetAndBoot(cdp, url, { viewport: VIEWPORTS.desktop, seed: createDefaultSeed({ worldbooks: { A: { entries } } }) });
        const click = selector => cdp.evalFn(s => document.querySelector(s).click(), selector);
        const wait = condition => waitForCondition(cdp, condition);
        const launch = () => cdp.evalFn(async path => {
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            openWorldbookStitchModal({ stack: true, leftBook: 'A', rightBook: 'A' });
        }, plugin);
        await launch();
        await wait(() => document.querySelector('[data-toggle-expand="left"]') && !!document.querySelector('[data-toggle-expand="right"]'));
        await click('[data-toggle-expand="right"][data-uid="0"]');
        await click('[data-ie-fullscreen="right"][data-uid="0"]');
        const result = await cdp.evalFn(async () => {
            const a = document.querySelector('[data-fse-textarea]');
            const b = document.querySelector('[data-split-textarea]');
            const sel = document.querySelector('.wbo-split-head select');
            const send = (el, value, type = 'input') => {
                el.value = value;
                el.dispatchEvent(new Event(type, { bubbles: true }));
            };
            send(sel, '0', 'change');
            send(a, 'first edit');
            const mirror = [b.readOnly, b.value];
            send(sel, '1', 'change');
            const independent = [b.readOnly, b.value];
            send(b, 'second edit');
            send(sel, '0', 'change');
            document.querySelector('[data-wbo-confirm-ok]').click();
            await Promise.resolve();
            return [mirror, independent, b.readOnly, b.value, a.value];
        });
        assert.deepEqual(result, [[true, 'first edit'], [false, 'b'], true, 'first edit', 'first edit']);
        await click('[data-fse-apply]');
        await wait(() => !document.querySelector('[data-fse-textarea]') && !!document.querySelector('[data-save-draft="right"]'));
        await click('[data-stitch-close]');
        await wait(() => !!document.querySelector('[data-wbo-close-keep]'));
        await click('[data-wbo-close-keep]');
        await wait(() => !document.querySelector('.wbo-stitch-modal'));
        await launch();
        await wait(() => document.querySelector('[data-save-draft="right"]') && !!document.querySelector('[data-toggle-expand="left"]'));
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);
        await click('[data-save-draft="right"]');
        await wait(() => !document.querySelector('[data-save-draft="right"]'));
        const snapshot = server.getStateSnapshot();
        assert.equal(snapshot.metrics.worldEditCalls.length, 1);
        assert.deepEqual(Object.values(snapshot.worldbooks.A.entries).map(row => row.content), ['first edit', 'second edit']);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('worldbook + preset: close to memory, keep and save only the preset with its metadata', async () => {
    const server = createMockStServer();
    const url = await server.start();
    let cdp;
    try {
        cdp = await launchEdgeCdp();
        const worldbooks = { A: { entries: { 0: { uid: 0, comment: 'first', content: 'book body' } } } };
        await resetAndBoot(cdp, url, { viewport: VIEWPORTS.desktop, seed: createDefaultSeed({ worldbooks }) });
        const click = selector => cdp.evalFn(s => document.querySelector(s).click(), selector);
        const wait = condition => waitForCondition(cdp, condition);
        await cdp.evalFn(() => {
            const prompt = { identifier: '0', name: 'base', content: 'preset body', enabled: true,
                role: 'system', injection_position: 1, injection_depth: 4, injection_order: 9 };
            let preset = { prompts: [prompt], prompt_order: [{ character_id: 100001, order: [{ identifier: '0', enabled: true }] }] };
            const getContext = SillyTavern.getContext;
            const fetch = window.fetch.bind(window);
            window.savedPresets = [];
            window.fetch = async (path, options) => {
                if (path === '/api/settings/get') return Response.json({ openai_setting_names: ['P'], openai_settings: [JSON.stringify(preset)] });
                if (path === '/api/presets/get') return Response.json({ preset });
                if (path === '/api/presets/save') {
                    const body = JSON.parse(options.body);
                    window.savedPresets.push(body);
                    preset = body.preset;
                    return Response.json({ name: body.name });
                }
                return fetch(path, options);
            };
            SillyTavern.getContext = () => ({ ...getContext(), getPresetManager: () => ({
                getAllPresets: () => ['P'], getCompletionPresetByName: () => preset, savePreset() {},
            }) });
        });
        const launch = () => cdp.evalFn(async path => {
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            openWorldbookStitchModal({ stack: true, leftBook: 'A', rightKind: 'preset', rightBook: 'P' });
        }, plugin);
        await launch();
        await wait(() => document.querySelector('[data-toggle-expand="left"]') && !!document.querySelector('[data-toggle-expand="right"]'));
        await click('[data-toggle-expand="left"][data-uid="0"]');
        await click('[data-ie-fullscreen="left"][data-uid="0"]');
        assert.deepEqual(await cdp.evalFn(() => {
            const a = document.querySelector('[data-fse-textarea]');
            const b = document.querySelector('[data-split-textarea]');
            const sel = document.querySelector('.wbo-split-head select');
            sel.value = '0';
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            const before = [a.value, b.value, b.readOnly];
            for (const el of [a, b]) {
                el.value += ' edited';
                el.dispatchEvent(new Event('input', { bubbles: true }));
            }
            return before;
        }), ['book body', 'preset body', false]);
        await click('[data-fse-close]');
        await click('[data-wbo-confirm-ok]');
        await wait(() => !document.querySelector('.wbo-split-editor'));
        await click('[data-stitch-close]');
        await wait(() => !!document.querySelector('[data-wbo-close-keep]'));
        await click('[data-wbo-close-keep]');
        await wait(() => !document.querySelector('.wbo-stitch-modal'));
        await launch();
        await wait(() => document.querySelector('[data-save-draft="right"]') && !!document.querySelector('[data-save-draft="left"]'));
        assert.equal(await cdp.evalFn(() => window.savedPresets.length), 0);
        await click('[data-save-draft="right"]');
        await wait(() => !document.querySelector('[data-save-draft="right"]'));
        const saves = await cdp.evalFn(() => window.savedPresets);
        assert.equal(saves.length, 1);
        assert.equal(saves[0].name, 'P');
        const row = saves[0].preset.prompts[0];
        assert.deepEqual([row.name, row.content, row.role, row.injection_position, row.injection_depth, row.injection_order],
            ['base', 'preset body edited', 'system', 1, 4, 9]);
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);
        assert.deepEqual(cdp.getErrors().runtimeErrors, []);
    } finally {
        await cdp?.close();
        await server.stop();
    }
});

test('single pane fills the viewport and compares, clears and restores without replacing the primary editor', async t => {
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    for (const [width, titles] of [[360, ['unrelated', 'other']], [390, ['MAIN', ' Main ']], [440, ['other', ' mAiN ']]]) {
        const server = createMockStServer();
        const url = await server.start();
        t.after(() => server.stop());
        const book = comments => ({ entries: Object.fromEntries(comments.map((comment, uid) =>
            [uid, { uid, comment, content: 'body' + uid, displayIndex: uid }])) });
        const seed = createDefaultSeed({ worldbooks: { A: book(['Main']), B: book(titles) } });
        await resetAndBoot(cdp, url, { viewport: { ...VIEWPORTS.mobile, width }, seed });
        await cdp.evalFn(async path => {
            const { openWorldbookStitchModal } = await import(path + 'src/panel-stitch.js');
            openWorldbookStitchModal({ stack: true, leftBook: 'A', rightBook: 'B' });
        }, plugin);
        await waitForCondition(cdp, () => ['left', 'right'].every(side => document.querySelector('[data-toggle-expand="' + side + '"]')));
        await cdp.evalFn(() => document.querySelector('[data-toggle-expand="left"][data-uid="0"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-ie-fullscreen="left"]'));
        await cdp.evalFn(() => document.querySelector('[data-ie-fullscreen="left"]').click());
        await waitForCondition(cdp, () => !!document.querySelector('[data-split-textarea]'));
        const result = await cdp.evalFn(async () => {
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            const q = s => document.querySelector('.wbo-split-editor ' + s);
            const a = q('[data-fse-textarea]'), b = q('[data-split-textarea]');
            const first = a.closest('[data-split-side]'), second = b.closest('[data-split-side]');
            const sel = q('select.wbo-select.wbo-split-peer-select');
            const send = value => {
                sel.value = value;
                sel.dispatchEvent(new Event('change', { bubbles: true }));
            };
            const initial = [second.hidden, sel.value, b.value];
            const full = () => first.contains(sel) && sel.selectedOptions[0].textContent === '对比…'
                && sel.offsetWidth > 0 && !second.offsetHeight && first.offsetHeight >= first.parentElement.clientHeight - 2;
            const ready = second.hidden ? full() : second.contains(sel);
            a.focus({ preventScroll: true });
            a.setSelectionRange(1, 3);
            send('0');
            const splitHeight = a.offsetHeight;
            const toggle = first.querySelector('button');
            b.value = 'edited';
            b.dispatchEvent(new Event('input', { bubbles: true }));
            b.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
            send('1');
            toggle.click();
            const blocked = !second.hidden && sel.value === '0' && b.value === 'edited';
            b.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
            toggle.click();
            const collapsed = second.hidden && toggle.textContent === '恢复分屏';
            toggle.click();
            const restored = !second.hidden && b.value === 'edited';
            send('');
            document.querySelector('[data-wbo-confirm-ok]').click();
            await Promise.resolve();
            const cleared = full() && second.hidden && a.offsetHeight > splitHeight;
            const same = q('[data-fse-textarea]') === a && document.activeElement === a
                && a.selectionStart === 1 && a.selectionEnd === 3;
            send('0');
            const draft = b.value;
            second.querySelector('button').click();
            send('');
            const fromPeerOnly = !first.hidden && full();
            q('[data-fse-close]').click();
            document.querySelector('[data-wbo-confirm-ok]').click();
            await Promise.resolve();
            return { initial, ready, blocked, collapsed, restored, cleared, same, draft, fromPeerOnly };
        });
        assert.deepEqual(result, { initial: width === 440 ? [false, '1', 'body1'] : [true, '', ''],
            ready: true, blocked: true, collapsed: true, restored: true, cleared: true,
            same: true, draft: 'edited', fromPeerOnly: true });
        assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);
    }
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
});

test('read-only origin confirms only remembered peer drafts, rejects conflicts and retries failures', async t => {
    const server = createMockStServer();
    const url = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    await resetAndBoot(cdp, url, { viewport: VIEWPORTS.mobile, seed: createDefaultSeed() });
    const results = await cdp.evalFn(async path => {
        const { openStitchSplit } = await import(path + 'src/stitch-fullscreen-split.js');
        const keyFor = (...parts) => JSON.stringify(parts);
        const cases = [];
        for (const mode of ['automatic', 'manual', 'conflict']) {
            const draft = { side: 'right', kind: 'worldbook', targetName: 'B', uid: '0', dirty: true, content: 'pending' };
            const draftEdits = new Map([[keyFor('right', 'worldbook', 'B', '0'), draft]]);
            if (mode === 'conflict') draftEdits.set(keyFor('left', 'worldbook', 'B', '0'),
                { ...draft, side: 'left', content: 'other' });
            const state = { draftEdits, leftTarget: 'A', leftKind: 'worldbook', leftSelected: new Set(),
                leftRawEntries: [{ uid: 0, title: mode === 'manual' ? '' : ' name ', content: 'readonly' }],
                rightTarget: 'B', rightKind: 'worldbook', rightSelected: new Set(),
                rightRawEntries: [{ uid: 0, title: mode === 'manual' ? '全屏编辑' : 'NAME', content: 'base' },
                    { uid: 1, title: 'clean', content: 'clean' }] };
            const attempts = [], warnings = [], published = [];
            const overlay = document.createElement('div');
            const modal = document.createElement('div');
            overlay.appendChild(modal);
            document.body.appendChild(overlay);
            const close = () => { options.onClose('readonly'); overlay.remove(); };
            let options;
            openStitchSplit({ state, side: 'left', uid: 0, title: '全屏编辑', keyFor, isVirtualSide: s => s === 'left',
                disposers: new Set(), warn: msg => warnings.push(msg), publish: item => published.push(item.uid),
                createEditor(opts) {
                    options = opts;
                    modal.innerHTML = '<div class="wbo-fse-body"><textarea data-fse-textarea readonly>readonly</textarea></div>'
                        + '<button data-editor-save disabled></button>';
                    return { overlay, modal, close };
                },
                apply(buffer) {
                    attempts.push([...buffer.touched.values()].map(row => [row.targetName, row.uid, buffer.value(row)]));
                    if (attempts.length === 1) throw Error('retry');
                    return true;
                },
            });
            const b = modal.querySelector('[data-split-textarea]');
            const sel = modal.querySelector('select');
            const choose = value => { sel.value = value; sel.dispatchEvent(new Event('change')); };
            const initial = sel.value;
            if (mode === 'manual') choose('0');
            if (mode === 'conflict') {
                cases.push([b.readOnly, warnings.length, [...draftEdits.values()].map(d => d.content)]);
                close();
                continue;
            }
            choose('1');
            choose('0');
            const confirm = async () => {
                modal.querySelector('[data-editor-save]').click();
                await new Promise(r => setTimeout(r, 0));
            };
            b.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
            await confirm();
            const blocked = !attempts.length;
            b.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
            await confirm();
            const retained = overlay.isConnected && b.value === 'pending';
            await confirm();
            cases.push([initial, blocked, retained, !overlay.isConnected, warnings, published, attempts]);
        }
        return cases;
    }, plugin);
    const dirty = [['B', '0', 'pending']];
    assert.deepEqual(results, [
        ...['0', ''].map(initial => [initial, true, true, true, ['retry'], [], [dirty, dirty]]),
        [true, 1, ['pending', 'other']],
    ]);
    assert.equal(server.getStateSnapshot().metrics.worldEditCalls.length, 0);
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
});
