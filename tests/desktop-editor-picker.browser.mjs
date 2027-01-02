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

test('desktop editor keeps search explicit and sticky headings above books', { timeout: 45000 }, async t => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    const currentBook = '角色主书';
    const globalBooks = ['已挂载甲', '已挂载乙'];
    const groupBooks = Array.from({ length: 20 }, (_, index) => `探针书${String(index).padStart(2, '0')}`);
    await resetAndBoot(cdp, base, { viewport: VIEWPORTS.desktop, seed: createDefaultSeed({
        characters: [{ avatar: 'fixture.png', name: '测试角色', data: { name: '测试角色', extensions: { world: currentBook } } }],
        characterId: 0,
        selected_world_info: globalBooks,
        worldbooks: Object.fromEntries([currentBook, ...globalBooks, ...groupBooks, '另一组书'].map(name => [name, { entries: {} }])),
        pluginSettings: {
            autoScanNewCharacters: false, showNativeOptgroups: true, editorHiddenGroupIds: [],
            themePalette: 'host', outsideDropdownFollowHostTheme: true,
            groups: [{ id: 'sticky', name: '长组' }, { id: 'spare', name: '另一组' }],
            assignments: { ...Object.fromEntries(groupBooks.map(name => [name, 'sticky'])), 另一组书: 'spare' },
        },
    }) });
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await cdp.evalFn(() => {
        document.getElementById('WorldInfo').classList.remove('closedDrawer');
        const editor = jQuery('#world_editor_select');
        const selection = editor.data('select2').$container[0].querySelector('.select2-selection');
        selection.tabIndex = 0;
        // Bridge only the retained mock's missing Select2 query API. The real
        // renderer/matcher and WBO's debounced handler are still exercised.
        const instance = editor.data('select2');
        if (typeof instance.trigger !== 'function') {
            const nativeAdd = EventTarget.prototype.addEventListener;
            let renderer;
            EventTarget.prototype.addEventListener = function(type, fn, opts) {
                if (type === 'input' && this.matches?.('.select2-search__field') && !(opts === true || opts?.capture) && !renderer) renderer = fn;
                return nativeAdd.call(this, type, fn, opts);
            };
            editor.on('select2:open.fixtureQuery', () => {
                EventTarget.prototype.addEventListener = nativeAdd;
                if (!renderer) throw new Error('Mock Select2 query renderer not found');
                const field = instance.$dropdown[0].querySelector('.select2-search__field');
                instance.trigger = (type, params) => { if (type === 'query') { field.value = params.term; renderer.call(field, new Event('input')); } };
            });
        }
        editor.on('select2:open.fixture', () => {
            const popup = editor.data('select2').$dropdown[0];
            popup.querySelector('.select2-results__options').id = 'select2-world_editor_select-results';
            const field = popup.querySelector('.select2-search__field');
            field.focus();
            setTimeout(() => field.focus(), 0);
            popup.addEventListener('mouseup', event => {
                if (event.target.closest('li[role="option"]')) window.fixtureMouseUpSelects++;
            });
        });
        selection.dataset.fixtureEditorSelect = '1';
        const sheet = document.createElement('style');
        sheet.textContent = `
            .select2-dropdown { background-color: rgb(242, 239, 233) !important }
            #select2-world_editor_select-results,
            #select2-world_editor_select-results .select2-results__options--nested { background-color: transparent !important }
            #select2-world_editor_select-results .select2-results__option:not(.select2-results__option--group) {
                background-color: transparent !important; position: relative; z-index: 8;
            }`;
        document.head.append(sheet);
        window.fixtureSelections = 0;
        window.fixtureMouseUpSelects = 0;
        editor.on('change.fixture', () => window.fixtureSelections++);
    });
    await cdp.clickSelector('[data-fixture-editor-select]');
    await waitForCondition(cdp, () => !!document.querySelector('[data-wbo-instance-role="editor"] .wbo-dd-filter-bar'));
    await new Promise(resolve => setTimeout(resolve, 175));
    assert.equal(await cdp.evalFn(() => document.activeElement.matches('.select2-search__field')), false);

    const edges = await cdp.evalFn(() => {
        const list = document.getElementById('select2-world_editor_select-results');
        const visible = [...list.children].filter(row => row.getClientRects().length);
        return visible.slice(0, 3).map(row => ({ book: row.querySelector('[data-wbo-world]')?.dataset.wboWorld,
            boundary: row.hasAttribute('data-wbo-editor-divider'),
            line: getComputedStyle(row, '::after').borderBottomWidth }));
    });
    assert.equal(edges[0].book, currentBook);
    assert.equal(edges[0].boundary, true);
    assert.ok(edges[1].book !== edges[2].book && globalBooks.includes(edges[1].book) && globalBooks.includes(edges[2].book));
    assert.equal(edges[1].boundary, false);
    assert.equal(edges[2].boundary, true);
    assert.equal(edges[2].line, '1px');

    await cdp.clickSelector('[data-wbo-instance-role="editor"] [data-wbo-pill="sticky"]');
    const point = await cdp.evalFn(async () => {
        const group = document.querySelector('#select2-world_editor_select-results li[data-wbo-dd-group="sticky"]');
        const head = group.querySelector('.wbo-dd-group-head');
        const list = document.getElementById('select2-world_editor_select-results');
        const scrollHost = [list, ...(() => { const parents = []; for (let el = list.parentElement; el && el.closest('.select2-dropdown'); el = el.parentElement) parents.push(el); return parents; })()]
            .find(el => el.scrollHeight > el.clientHeight + 10 && /auto|scroll/.test(getComputedStyle(el).overflowY));
        if (!scrollHost) throw new Error('Sticky fixture has no scrolling results host');
        // Constrain this specific fixture to a genuinely scrollable viewport
        // so the original header can pass completely above the list edge.
        scrollHost.style.setProperty('max-height', '190px', 'important');
        const before = head.getBoundingClientRect().top;
        const scrollBox = scrollHost.getBoundingClientRect();
        scrollHost.scrollTop += Math.max(120, before - scrollBox.top + 100);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (scrollHost.scrollTop <= 0) throw new Error('Sticky fixture did not scroll: ' + before);
        // The current design intentionally docks the sticky heading outside the
        // scrolling list. No book can bleed through the heading in WKWebView.
        const slot = list.parentElement.querySelector('.wbo-ext-sticky-slot:not([hidden])');
        const sticky = slot?.querySelector('.wbo-ext-sticky-head[data-wbo-dd-group="sticky"]');
        if (!sticky) throw new Error('Docked header missing: ' + JSON.stringify({ scrollTop: scrollHost.scrollTop, headTop: head.getBoundingClientRect().top, slot: slot?.outerHTML.slice(0, 400) }));
        const box = sticky.getBoundingClientRect(), listBox = list.getBoundingClientRect();
        const x = Math.trunc(box.left + box.width / 2), y = Math.trunc(box.top + box.height / 2);
        return { x, y, separate: !list.contains(sticky) && box.bottom <= listBox.top + 1,
            hit: document.elementFromPoint(x, y)?.closest('.wbo-ext-sticky-head') === sticky,
            paint: getComputedStyle(head).backgroundColor, scrollTop: scrollHost.scrollTop };
    });
    assert.equal(point.separate, true, JSON.stringify(point));
    assert.equal(point.hit, true, JSON.stringify(point));
    assert.match(point.paint, /^rgb\(/);
    await cdp.clickPoint(point.x, point.y);
    assert.deepEqual(await cdp.evalFn(() => {
        const group = document.querySelector('#select2-world_editor_select-results li[data-wbo-dd-group="sticky"]');
        return [group.querySelector('.wbo-dd-group-head').getAttribute('aria-expanded'),
            [...group.querySelectorAll('li')].filter(row => row.getClientRects().length).length, window.fixtureSelections, window.fixtureMouseUpSelects];
    }), ['false', 0, 0, 0]);

    assert.deepEqual(await cdp.evalFn(() => {
        const group = document.querySelector('#select2-world_editor_select-results li[data-wbo-dd-group="sticky"]');
        const head = group.querySelector('.wbo-dd-group-head');
        const first = group.querySelector('li[role="option"]');
        head.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        first.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
        first.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        return [head.getAttribute('aria-expanded'), first.getClientRects().length, window.fixtureSelections, window.fixtureMouseUpSelects];
    }), ['true', 1, 0, 0]);

    await cdp.clickSelector('[data-wbo-instance-role="editor"] .select2-search__field');
    assert.equal(await cdp.evalFn(() => document.activeElement.matches('.select2-search__field')), true);
    await cdp.send('Input.insertText', { text: '探针书03' });
    await waitForCondition(cdp, () => {
        const list = document.querySelector('#select2-world_editor_select-results');
        return !!list?.querySelector('[data-wbo-world="探针书03"]') && !list.querySelector('[data-wbo-editor-divider]');
    });
    assert.equal(await cdp.evalFn(() => document.querySelectorAll('#select2-world_editor_select-results [data-wbo-editor-divider]').length), 0);
    await cdp.clickSelector('#select2-world_editor_select-results [data-wbo-world="探针书03"]');
    await waitForCondition(cdp, () => !document.querySelector('[data-wbo-instance-role="editor"] .select2-search__field'));
    assert.equal(await cdp.evalFn(() => window.fixtureSelections), 1);
    await cdp.evalFn(() => jQuery('#world_editor_select').select2('open'));
    await waitForCondition(cdp, () => document.activeElement.matches('.select2-search__field'));
    await cdp.evalFn(() => jQuery('#world_editor_select').select2('close'));
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
});
