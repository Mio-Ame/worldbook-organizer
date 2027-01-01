import test from 'node:test';
import assert from 'node:assert/strict';
import { createDedupSelectionIndex, createDedupConfirmationChoices } from '../src/panel-dedup.js';
import { loadSharedChatCounts } from '../src/panel-scan-view.js';
import { isIosWebKit, isLowMemMobile } from '../src/core/env.js';
import { installMockNativeFilterDom, normalizeSettings } from './core-prelude.mjs';

test('W1a selection uses a stable book index and incremental counters, including repeated rows', () => {
    const selected = new Set(['risky']);
    const suggested = new Map([['dup', {}], ['other', {}]]);
    let reads = 0;
    const meta = new Map([['risky', { isGlobal: true }]]);
    const metaMap = { get(key) { reads++; return meta.get(key); } };
    const rows = [{ value: 'dup', checked: false }, { value: 'dup', checked: false }, { value: 'other', checked: false }];
    for (let i = 0; i < 2000; i++) rows.push({ value: 'unused-' + i, checked: false });
    const index = createDedupSelectionIndex(selected, suggested, metaMap, rows);
    assert.equal(index.riskyCount, 1);
    reads = 0;
    index.set('dup', true);
    assert.equal(reads, 1);
    assert.ok(rows[0].checked && rows[1].checked);
    assert.equal(index.allSuggestedSelected, false);
    index.set('other', true);
    assert.equal(index.allSuggestedSelected, true);
    index.set('risky', false);
    assert.equal(index.riskyCount, 0);
    index.set('dup', false);
    assert.ok(!rows[0].checked && !rows[1].checked);
    assert.equal(index.allSuggestedSelected, false);
    assert.equal(reads, 4);
    selected.clear();
    index.recount();
    assert.equal(index.riskyCount, 0);
});

test('W1a lazy branch choices persist by avatar and cannot select a current-chat card', () => {
    const choices = createDedupConfirmationChoices([
        { avatar: 'a.png', rebindBooks: ['Keep 1', 'Keep 2'] },
        { avatar: 'b.png', rebindBooks: ['Keep 3'], isCurrent: true },
    ]);
    assert.deepEqual([...choices.selectedCards], ['a.png']);
    choices.setCard('a.png', false);
    choices.setCard('b.png', true);
    choices.setRebind('a.png', 'Keep 2');
    choices.setDeleteChats(true);
    assert.deepEqual([...choices.selectedCards], []);
    assert.equal(choices.rebindTargets.get('a.png'), 'Keep 2');
    assert.equal(choices.deleteChats, true);
    choices.setDeleteChats(false);
    assert.equal(choices.deleteChats, false);
});

test('W1a iPad desktop UA uses serial chat counts; late response after abort cannot publish or trigger fallback', async t => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 Macintosh', platform: 'MacIntel', maxTouchPoints: 5 } });
    t.after(() => { if (original) Object.defineProperty(globalThis, 'navigator', original); else delete globalThis.navigator; });
    assert.equal(isIosWebKit(), true);
    assert.equal(isLowMemMobile(), true);
    let active = 0, peak = 0;
    const requests = [];
    let heldResolve;
    let hold = false;
    t.mock.method(globalThis, 'fetch', async (url, { body }) => {
        const name = JSON.parse(body).avatar_url;
        requests.push([url, name]);
        peak = Math.max(peak, ++active);
        if (hold) await new Promise(resolve => { heldResolve = resolve; });
        else await new Promise(resolve => setTimeout(resolve, 3));
        active--;
        if (name === 'bad') return Response.json({ unsupported: true });
        return Response.json([{}]);
    });
    const counts = await loadSharedChatCounts(['a', 'a', 'bad', 'b'], new AbortController().signal);
    assert.deepEqual([...counts], [['a', 1], ['bad', null], ['b', 1]]);
    assert.equal(peak, 1);
    assert.equal(requests.filter(([, name]) => name === 'a').length, 1);
    hold = true;
    const controller = new AbortController();
    const progress = [];
    const pending = loadSharedChatCounts(['late', 'never'], controller.signal, (...args) => progress.push(args));
    await new Promise(resolve => setTimeout(resolve, 1));
    assert.equal(typeof heldResolve, 'function');
    controller.abort();
    heldResolve();
    assert.deepEqual([...await pending], []);
    assert.deepEqual(progress, []);
    assert.equal(requests.filter(([, name]) => name === 'late').length, 1);
    assert.ok(!requests.some(([, name]) => name === 'never'));
});

const sample = { entries: { 0: { uid: 0, comment: 'test', content: 'same content', key: ['test'], disable: false, order: 1 } } };
async function waitFor(condition, timeout = 3000) {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
        const value = condition();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error('timed out');
}
test('W1a low-memory scan does not retain a reusable session after closing', async t => {
    const dom = installMockNativeFilterDom({ innerWidth: 390, innerHeight: 844 });
    const prevHost = globalThis.SillyTavern;
    const prevTauri = globalThis.__TAURITAVERN__;
    globalThis.__TAURITAVERN__ = true;
    const context = { getWorldInfoNames: () => ['W1a A', 'W1a B'], characters: [], extensionSettings: { worldbook_organizer: {} } };
    globalThis.SillyTavern = { getContext: () => context };
    t.mock.method(globalThis, 'fetch', async () => Response.json(sample));
    const { bindPanelCallbacks } = await import('../src/panel-window.js');
    const { openWorldbookDedupModal } = await import('../src/panel-dedup.js');
    bindPanelCallbacks({ getState: () => ({ settings: normalizeSettings({}) }), onMutation: async () => {} });
    let handle = openWorldbookDedupModal({ stack: true });
    try {
        handle.modal.querySelector('[data-dedup-start]').click();
        await waitFor(() => handle.modal.querySelector('[data-dedup-auto-select]'));
        handle.close();
        handle = openWorldbookDedupModal({ stack: true });
        assert.equal(handle.modal.querySelector('[data-dedup-session-reuse]'), null);
        assert.ok(handle.modal.querySelector('.wbo-dedup-intro'));
    } finally {
        handle?.close();
        globalThis.SillyTavern = prevHost;
        globalThis.__TAURITAVERN__ = prevTauri;
        dom.restore();
    }
});
