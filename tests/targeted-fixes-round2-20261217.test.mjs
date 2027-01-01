import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { installMockNativeFilterDom } from './core-prelude.mjs';

const clone = (value) => (value === undefined ? value : JSON.parse(JSON.stringify(value)));
const flush = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(getValue, { timeout = 2500, interval = 5 } = {}) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const value = getValue();
        if (value) return value;
        await flush(interval);
    }
    assert.fail('Timed out waiting for fixture state');
}

const jsonResponse = (payload, { ok = true, status = 200 } = {}) => ({
    ok,
    status,
    json: async () => payload,
});

test('entry-groups group batch checkbox only selects entries visible under the current filter', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const egPanel = await import('../src/entry-groups/panel.js');
    const book = {
        entries: {
            0: { uid: 0, comment: 'Alpha rule', key: ['alpha'], keysecondary: [], content: 'alpha body', disable: false, displayIndex: 0 },
            1: { uid: 1, comment: 'Beta rule', key: ['beta'], keysecondary: [], content: 'beta body', disable: false, displayIndex: 1 },
            2: { uid: 2, comment: 'Gamma rule', key: ['gamma'], keysecondary: [], content: 'gamma body', disable: false, displayIndex: 2 },
        },
    };
    const egSettings = {
        lastOpenedBook: 'BookA',
        books: {
            BookA: {
                groups: [{ id: 'g1', name: 'Group 1', mode: 'normal', color: '#5b8def', collapsed: false }],
                assignments: { 0: 'g1', 1: 'g1' },
                ungroupedCollapsed: false,
            },
        },
    };
    const ctx = {
        characters: [],
        extensionSettings: { worldbook_entry_groups: egSettings },
        getWorldInfoNames: () => ['BookA'],
        saveSettingsDebounced: () => {},
    };
    globalThis.SillyTavern = { getContext: () => ctx };
    globalThis.fetch = async (url) => {
        if (String(url).includes('/api/worldinfo/get')) return jsonResponse(clone(book));
        return jsonResponse({});
    };
    try {
        egPanel.bindPanelCallbacks({ getWorldNames: () => ['BookA'], refreshWorldList: async () => {}, openHostEditor: async () => {} });
        await egPanel.openEntryGroupsModal({ worldName: 'BookA' });
        const backdrop = dom.doc.getElementById('weg-modal-backdrop');
        assert.ok(backdrop, 'entry-groups modal mounts');
        const search = backdrop.querySelector('#weg-search-input');
        assert.ok(search);
        search.value = 'Alpha';
        search.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        await flush(220);
        const enterBatch = backdrop.querySelector('[data-weg-footer-action="enter-batch"]');
        assert.ok(enterBatch);
        enterBatch.click();
        const groupBatch = backdrop.querySelector('[data-weg-group-batch="g1"]');
        assert.ok(groupBatch, 'group batch checkbox renders after entering batch mode');
        groupBatch.click();
        const footerCount = () => backdrop.querySelector('.weg-footer-status strong')?.textContent;

        search.value = '';
        search.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        await flush(220);
        const alphaRow = backdrop.querySelector('.weg-entry-row[data-weg-entry-row="0"]');
        const betaRow = backdrop.querySelector('.weg-entry-row[data-weg-entry-row="1"]');
        assert.ok(alphaRow && betaRow, 'clearing search reveals both entries');
        assert.equal(alphaRow.classList.contains('is-batch-selected'), true);
        assert.equal(betaRow.classList.contains('is-batch-selected'), false, 'filtered-out Beta must not be selected by the group checkbox');
        assert.equal(footerCount(), '1', 'only the visible Alpha entry is selected');
    } finally {
        egPanel.teardownPanels();
        egPanel.bindPanelCallbacks(null);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('manager batch selection drops books hidden by the current search before batch operations', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 860 });
    const panel = await import('../src/panel-manager.js');
    const { bindPanelCallbacks } = await import('../src/panel-window.js');
    const { normalizeSettings, addCustomGroup, classifyWorldbooks } = await import('./core-prelude.mjs');
    const prevST = globalThis.SillyTavern;
    const prevCallbacks = bindPanelCallbacks._callbacks;
    const settings = normalizeSettings({ showCharBooks: true });
    const group = addCustomGroup(settings, { name: 'Group 1' });
    settings.assignments.Alpha = group.id;
    settings.assignments.Beta = group.id;
    const books = ['Alpha', 'Beta', 'Gamma'];
    const bindingMap = new Map();
    const classification = classifyWorldbooks({ worldNames: books, bindingMap, settings });
    globalThis.SillyTavern = {
        getContext: () => ({ getWorldInfoNames: () => books, extensionSettings: { worldbook_organizer: settings } }),
    };
    let mutationCount = 0;
    bindPanelCallbacks({
        getState: () => ({ settings, classification, bindingMap }),
        onMutation: async () => { mutationCount += 1; },
        onRescan: async () => {},
    });
    try {
        panel.openManagerModal();
        dom.doc.querySelector('#wbo-mgr-batch-btn').click();
        dom.doc.querySelector('.wbo-book-row[data-book="Alpha"] .wbo-book-main').click();
        dom.doc.querySelector('.wbo-book-row[data-book="Beta"] .wbo-book-main').click();
        assert.equal(dom.doc.querySelector('#wbo-batch-count').textContent.trim(), '已选 2 本');

        const search = dom.doc.querySelector('#wbo-mgr-search-input');
        search.value = 'Alpha';
        search.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        await flush(140);
        assert.equal(dom.doc.querySelector('#wbo-batch-count').textContent.trim(), '已选 1 本',
            'Beta was filtered out and must leave the batch selection');

        dom.doc.querySelector('#wbo-batch-ungroup-btn').click();
        await flush(40);
        assert.equal(settings.assignments.Alpha, undefined, 'visible selected Alpha is ungrouped');
        assert.equal(settings.assignments.Beta, group.id, 'hidden Beta keeps its original group');
        assert.ok(mutationCount >= 1);

        search.value = '';
        search.dispatchEvent(new dom.MockEvent('input', { bubbles: true }));
        await flush(140);
    } finally {
        panel.closeManagerModal();
        bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        dom.restore();
    }
});

test('manager book menu only offers unbind for real character bindings and unbinds one owner directly with verified undo', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 860 });
    const panel = await import('../src/panel-manager.js');
    const { bindPanelCallbacks } = await import('../src/panel-window.js');
    const { normalizeSettings, classifyWorldbooks } = await import('./core-prelude.mjs');
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const prevCallbacks = bindPanelCallbacks._callbacks;
    const books = ['SoloBook', 'OtherBook'];
    const settings = normalizeSettings({ showCharBooks: true, charGroupCollapsed: false, ungroupedCollapsed: false });
    const bindingMap = new Map([
        ['SoloBook', [{ avatar: 'alice.png', charName: 'Alice', source: 'primary' }]],
    ]);
    const classification = classifyWorldbooks({ worldNames: books, bindingMap, settings });
    const alice = { avatar: 'alice.png', name: 'Alice', data: { name: 'Alice', extensions: { world: 'SoloBook' } } };
    const characters = [alice];
    const mergeCalls = [];
    globalThis.SillyTavern = {
        getContext: () => ({
            characterId: -1,
            characters,
            extensionSettings: { worldbook_organizer: settings },
            getWorldInfoNames: () => books,
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
            saveSettingsDebounced: () => {},
        }),
    };
    globalThis.fetch = async (url, init = {}) => {
        if (String(url).includes('/api/worldinfo/list')) return jsonResponse(books.map(file_id => ({file_id})));
        if (String(url).includes('/api/characters/merge-attributes')) {
            const body = JSON.parse(init.body || '{}');
            mergeCalls.push(body);
            const card = globalThis.SillyTavern.getContext().characters.find(item => item.avatar === body.avatar);
            card.data.extensions.world = body.data.extensions.world;
            return jsonResponse({ ok: true });
        }
        if (String(url).includes('/api/characters/get')) {
            const { avatar_url: avatar } = JSON.parse(init.body || '{}');
            const card = characters.find((item) => item.avatar === avatar);
            return jsonResponse(card ? clone(card) : {}, { ok: Boolean(card), status: card ? 200 : 404 });
        }
        return jsonResponse({});
    };
    let mutations = 0;
    bindPanelCallbacks({
        getState: () => ({ settings, classification, bindingMap }),
        onMutation: async () => { mutations += 1; },
        onRescan: async () => {},
    });
    try {
        panel.openManagerModal();
        await flush(60);
        const moreButton = (name) => dom.doc.querySelector(`.wbo-book-row[data-book="${name}"] [data-action="book-more-menu"]`);
        moreButton('SoloBook').click();
        assert.ok(dom.doc.querySelector('.wbo-book-more-popover [data-more-act="unbind-book-from-character"]'),
            'primary-bound book shows unbind action');
        moreButton('SoloBook').click();
        moreButton('OtherBook').click();
        assert.equal(dom.doc.querySelector('.wbo-book-more-popover [data-more-act="unbind-book-from-character"]'), null,
            'unbound book hides unbind action');
        moreButton('OtherBook').click();

        moreButton('SoloBook').click();
        dom.doc.querySelector('.wbo-book-more-popover [data-more-act="unbind-book-from-character"]').click();
        await flush(20);
        assert.equal(dom.doc.querySelector('.wbo-confirm-modal [data-wbo-confirm-ok]'), null, 'single-owner reversible unbind is direct');
        await flush(40);
        assert.equal(mergeCalls.length, 1);
        assert.equal(mergeCalls[0].avatar, 'alice.png');
        assert.deepEqual(mergeCalls[0].data, { extensions: { world: '' } });
        assert.equal(alice.data.extensions.world, '');
        assert.ok(mutations >= 1, 'view refresh runs after unbinding');
        const undo = dom.doc.querySelector('.wbo-undo-banner-btn');
        assert.ok(undo, 'only verified binding changes are reversible');
        undo.click();
        await flush(40);
        assert.equal(mergeCalls.length, 2);
        assert.equal(alice.data.extensions.world, 'SoloBook');
    } finally {
        panel.closeManagerModal();
        bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('manager unbind with multiple bound characters uses a lightweight picker and unbinds only checked owners', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 860 });
    const panel = await import('../src/panel-manager.js');
    const { bindPanelCallbacks } = await import('../src/panel-window.js');
    const { normalizeSettings, classifyWorldbooks } = await import('./core-prelude.mjs');
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const prevCallbacks = bindPanelCallbacks._callbacks;
    const books = ['SharedBook'];
    const settings = normalizeSettings({ showCharBooks: true, charGroupCollapsed: false, ungroupedCollapsed: false });
    const bindingMap = new Map([['SharedBook', [
        { avatar: 'alice.png', charName: 'Alice', source: 'primary' },
        { avatar: 'bob.png', charName: 'Bob', source: 'primary' },
    ]]]);
    const classification = classifyWorldbooks({ worldNames: books, bindingMap, settings });
    const alice = { avatar: 'alice.png', name: 'Alice', data: { name: 'Alice', extensions: { world: 'SharedBook' } } };
    const bob = { avatar: 'bob.png', name: 'Bob', data: { name: 'Bob', extensions: { world: 'SharedBook' } } };
    const mergeCalls = [];
    globalThis.SillyTavern = {
        getContext: () => ({
            characterId: -1,
            characters: [alice, bob],
            extensionSettings: { worldbook_organizer: settings },
            getWorldInfoNames: () => books,
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
            saveSettingsDebounced: () => {},
        }),
    };
    globalThis.fetch = async (url, init = {}) => {
        if (String(url).includes('/api/worldinfo/list')) return jsonResponse(books.map(file_id => ({file_id})));
        if (String(url).includes('/api/characters/merge-attributes')) {
            const body = JSON.parse(init.body || '{}');
            mergeCalls.push(body);
            const card = globalThis.SillyTavern.getContext().characters.find(item => item.avatar === body.avatar);
            card.data.extensions.world = body.data.extensions.world;
            return jsonResponse({ ok: true });
        }
        if (String(url).includes('/api/characters/get')) {
            const { avatar_url: avatar } = JSON.parse(init.body || '{}');
            const card = [alice, bob].find((item) => item.avatar === avatar);
            return jsonResponse(card ? clone(card) : {}, { ok: Boolean(card), status: card ? 200 : 404 });
        }
        return jsonResponse({});
    };
    let mutations = 0;
    bindPanelCallbacks({
        getState: () => ({ settings, classification, bindingMap }),
        onMutation: async () => { mutations += 1; },
        onRescan: async () => {},
    });
    try {
        panel.openManagerModal();
        await flush(60);
        dom.doc.querySelector('.wbo-book-row[data-book="SharedBook"] [data-action="book-more-menu"]').click();
        dom.doc.querySelector('.wbo-book-more-popover [data-more-act="unbind-book-from-character"]').click();
        await flush(20);
        const pickerChecks = [...dom.doc.querySelectorAll('input[data-unbind-avatar]')];
        assert.equal(pickerChecks.length, 2, 'both bound owners appear in the picker');
        assert.ok(pickerChecks.every((cb) => cb.checked === false), 'no owner is checked by default');
        const pickerConfirm = dom.doc.querySelector('[data-unbind-picker-confirm]');
        assert.ok(pickerConfirm);
        assert.equal(pickerConfirm.disabled, true, 'confirm stays disabled until an owner is checked');
        const aliceCheck = pickerChecks.find((cb) => cb.value === 'alice.png');
        aliceCheck.checked = true;
        aliceCheck.dispatchEvent(new dom.MockEvent('change', { bubbles: true }));
        assert.equal(pickerConfirm.disabled, false);
        pickerConfirm.click();
        await flush(20);
        assert.equal(dom.doc.querySelector('.wbo-confirm-modal [data-wbo-confirm-ok]'), null, 'real owner picker is the only selection step');
        await flush(40);
        assert.equal(mergeCalls.length, 1);
        assert.equal(mergeCalls[0].avatar, 'alice.png');
        assert.equal(alice.data.extensions.world, '');
        assert.equal(bob.data.extensions.world, 'SharedBook', 'unchecked Bob stays bound');
        assert.ok(mutations >= 1);
        const undo = dom.doc.querySelector('.wbo-undo-banner-btn');
        assert.ok(undo);
        undo.click();
        await flush(40);
        assert.equal(mergeCalls.length, 2);
        assert.equal(alice.data.extensions.world, 'SharedBook');
        assert.equal(bob.data.extensions.world, 'SharedBook');
    } finally {
        panel.closeManagerModal();
        bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('scan preview resolving after modal close does not write the preview cache', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1280, innerHeight: 860 });
    const { bindPanelCallbacks, _previewCache } = await import('../src/panel-window.js');
    const { openScanAndImportModal } = await import('../src/panel-scan.js');
    const { normalizeSettings, classifyWorldbooks } = await import('./core-prelude.mjs');
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const prevCallbacks = bindPanelCallbacks._callbacks;
    const settings = normalizeSettings({});
    const bindingMap = new Map([['SharedBook', [
        { avatar: 'alice.png', charName: 'Alice', source: 'primary' },
        { avatar: 'bob.png', charName: 'Bob', source: 'primary' },
    ]]]);
    const classification = classifyWorldbooks({ worldNames: ['SharedBook'], bindingMap, settings });
    const characters = [
        { avatar: 'alice.png', name: 'Alice', data: { name: 'Alice', extensions: { world: 'SharedBook' } } },
        { avatar: 'bob.png', name: 'Bob', data: { name: 'Bob', extensions: { world: 'SharedBook' } } },
    ];
    globalThis.SillyTavern = {
        getContext: () => ({ characters, getWorldInfoNames: () => ['SharedBook'], extensionSettings: {} }),
    };
    let resolveFetch = null;
    let fetchStarted = false;
    globalThis.fetch = async (url) => {
        if (String(url).includes('/api/worldinfo/get')) {
            fetchStarted = true;
            return new Promise((resolve) => {
                resolveFetch = () => resolve(jsonResponse({ entries: { 0: { uid: 0, comment: 'Rule', content: 'body', key: ['k'], disable: false } } }));
            });
        }
        return jsonResponse({});
    };
    bindPanelCallbacks({
        getState: () => ({ settings, classification, bindingMap }),
        onMutation: async () => {},
        onRescan: async () => {},
    });
    _previewCache.clear();
    try {
        openScanAndImportModal({ initialTab: 'shared' });
        const preview = dom.doc.querySelector('[data-cov-preview="SharedBook"]');
        assert.ok(preview, 'shared-book coverage row exposes inline preview');
        preview.click();
        await waitFor(() => fetchStarted && resolveFetch);
        dom.doc.querySelector('.wbo-modal-close').click();
        resolveFetch();
        await flush(60);
        assert.equal(_previewCache.has('SharedBook'), false, 'cancelled preview must not populate the shared preview cache');
    } finally {
        _previewCache.clear();
        bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('scan async guards protect preview catch writes and the final rescan call', () => {
    const source = readFileSync(new URL('../src/panel-scan-view.js', import.meta.url), 'utf8');
    const previewGuard = /if \(cancelSignal\.cancelled \|\| !modal\.isConnected \|\| !drawer\.isConnected\) return;/g;
    assert.ok((source.match(previewGuard) || []).length >= 2,
        'both preview success and catch paths check cancellation/modal/drawer before writing');
    assert.match(source, /catch \(err\) \{\s*if \(cancelSignal\.cancelled \|\| !modal\.isConnected \|\| !drawer\.isConnected\) return;/);
    assert.match(source, /if \(cancelSignal\.cancelled \|\| !modal\.isConnected\) return;\s*await _callbacks\.onRescan\(\);/,
        'the scan rescan callback is guarded against closed/cancelled modals');
});

test('entry search modal has no body observer and cancels its active stream when closed', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const pw = await import('../src/panel-window.js');
    const { normalizeSettings, classifyWorldbooks } = await import('./core-prelude.mjs');
    const { openEntrySearchModal } = await import('../src/panel-search.js');
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const prevCallbacks = pw._callbacks;
    const settings = normalizeSettings({ entrySearchScope: '__nonchar__' });
    const classification = classifyWorldbooks({ worldNames: ['BookA'], bindingMap: new Map(), settings });
    globalThis.SillyTavern = {
        getContext: () => ({
            characters: [],
            extensionSettings: { worldbook_organizer: settings },
            getWorldInfoNames: () => ['BookA'],
            saveSettingsDebounced: () => {},
        }),
    };
    let resolveFetch = null;
    let fetchStarted = false;
    globalThis.fetch = async (url) => {
        if (String(url).includes('/api/worldinfo/get')) {
            fetchStarted = true;
            return new Promise((resolve) => {
                resolveFetch = () => resolve(jsonResponse({ entries: {
                    0: { uid: 0, comment: 'needle rule', content: 'needle content', key: ['needle'], disable: false },
                } }));
            });
        }
        return jsonResponse({});
    };
    pw.bindPanelCallbacks({
        getState: () => ({ settings, classification }),
        onMutation: async () => {},
        onRescan: async () => {},
    });
    const bodyObservers = () => dom.observerInstances.filter((observer) => observer.target === dom.doc.body
        && observer.options?.childList && observer.options?.subtree !== true);
    let mockProto = null;
    const addedProtoMethods = [];
    try {
        const before = bodyObservers().length;
        openEntrySearchModal('');
        assert.equal(bodyObservers().length, before, 'entry search must not attach a cleanup MutationObserver to document.body');
        const modal = dom.doc.querySelector('.wbo-es-window');
        assert.ok(modal);
        mockProto = Object.getPrototypeOf(modal);
        const installShim = (name, fn) => {
            if (typeof mockProto[name] !== 'function') {
                mockProto[name] = fn;
                addedProtoMethods.push(name);
            }
        };
        installShim('after', function after(...nodes) {
            const parent = this.parentNode;
            if (!parent) return;
            const list = parent.childNodes || [];
            const index = list.indexOf(this);
            const ref = index >= 0 && index + 1 < list.length ? list[index + 1] : null;
            for (const node of nodes) parent.insertBefore(node, ref);
        });
        installShim('replaceChildren', function replaceChildren(...nodes) {
            while (this.firstChild) this.removeChild(this.firstChild);
            for (const node of nodes) if (node) this.appendChild(node);
        });
        installShim('append', function append(...nodes) {
            for (const node of nodes) if (node) this.appendChild(node);
        });
        const resultsEl = modal.querySelector('#wbo-es-results');
        const queryInput = modal.querySelector('#wbo-es-query');
        queryInput.value = 'needle';
        modal.querySelector('#wbo-es-run-btn').click();
        await waitFor(() => fetchStarted && resolveFetch);
        modal.querySelector('.wbo-modal-close').click();
        resolveFetch();
        await flush(80);
        assert.equal(resultsEl.textContent.includes('needle rule'), false, 'closed search must not render stale hits');
    } finally {
        for (const name of addedProtoMethods) {
            try { delete mockProto[name]; } catch { /* ignore */ }
        }
        pw.closeSubModal({ all: true, force: true });
        pw.bindPanelCallbacks(prevCallbacks);
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('quick visibility popover removes its document pointerdown listener when closed', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 800 });
    const quick = await import('../src/panel-quick.js');
    const { bindPanelCallbacks, closeGroupVisibilityPopover } = await import('../src/panel-window.js');
    const { normalizeSettings, classifyWorldbooks } = await import('./core-prelude.mjs');
    const prevCallbacks = bindPanelCallbacks._callbacks;
    const settings = normalizeSettings({});
    const classification = classifyWorldbooks({ worldNames: [], bindingMap: new Map(), settings });
    bindPanelCallbacks({
        getState: () => ({ settings, classification }),
        onMutation: async () => {},
        onRescan: async () => {},
    });
    const anchor = dom.doc.createElement('button');
    anchor.id = 'quick-test-anchor';
    dom.doc.body.appendChild(anchor);
    const pointerdownListeners = () => (dom.doc.documentElement._listeners.get('pointerdown') || [])
        .filter((entry) => entry.capture && entry.fn?.name === 'onOutsidePress').length;
    try {
        quick.openGroupVisibilityPopover(anchor, 'g1', 'Group 1');
        assert.equal(pointerdownListeners(), 1);
        dom.doc.getElementById('wbo-vis-popover-backdrop').click();
        assert.equal(pointerdownListeners(), 0, 'backdrop close removes the document pointerdown listener');

        quick.openGroupVisibilityPopover(anchor, 'g1', 'Group 1');
        assert.equal(pointerdownListeners(), 1);
        closeGroupVisibilityPopover();
        assert.equal(pointerdownListeners(), 0, 'shared close helper also removes the listener');
    } finally {
        closeGroupVisibilityPopover();
        bindPanelCallbacks(prevCallbacks);
        anchor.remove();
        dom.restore();
    }
});
