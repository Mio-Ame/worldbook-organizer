import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { chromium } = await import(process.env.WBO_PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
test.after(() => browser.close());

const undo = '.wbo-undo-banner-btn';
const remove = '[data-row-delete="left"][data-uid="0"]';
const toggle = '[data-entry-switch="left"][data-uid="1"]';
const history = '[data-capsule-undo="left"]';
const star = '[data-entry-star="left"][data-uid="0"]';
const libraryStar = '[data-entry-star="left"][data-uid="f0"]';

async function fixture(t, mode = 'book') {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
    const books = new Map(['A', 'B'].map(name => [name, { entries: [0, 1, 2].map(uid => ({
        uid, comment: name + uid, content: name + ' text ' + uid, key: [], constant: true, displayIndex: uid,
    })).reduce((all, entry) => ({ ...all, [entry.uid]: entry }), {}) }]));
    const writes = [];
    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'fixture.local') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html',
            body: '<!doctype html><link rel="stylesheet" href="/styles/10-base-window.css"><body><div id="chat"></div><div id="WorldInfo"></div>' });
        if (url.pathname.startsWith('/api/worldinfo/')) {
            const { name, data } = route.request().postDataJSON();
            if (url.pathname.endsWith('/get')) return route.fulfill({ json: books.get(name) || { entries: {} } });
            if (url.pathname.endsWith('/edit')) {
                writes.push(name);
                books.set(name, data);
                return route.fulfill({ json: { ok: true } });
            }
        }
        if (!/^\/(src|styles)\/[\w./-]+\.(css|js)$/.test(url.pathname)) return route.abort();
        return route.fulfill({ body: await readFile(new URL('..' + url.pathname, import.meta.url)),
            contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript' });
    });
    await page.goto('http://fixture.local/');
    await page.evaluate(async mode => {
        const { normalizeSettings, classifyWorldbooks } = await import('/src/core.js');
        const names = ['A', 'B'];
        const favorites = mode === 'book' ? [] : [0, 1, 2].map(i => ({
            id: 'f' + i, sourceKind: 'worldbook', sourceName: 'A', sourceUid: String(i),
            title: 'F' + i, content: 'favorite body ' + i, groupId: i === 2 ? 'g' : '',
        }));
        const settings = normalizeSettings({ favoriteEntries: favorites, favoriteEntryGroups: [{ id: 'g', name: 'Group' }] });
        const ctx = { extensionSettings: { worldbook_organizer: settings }, getWorldInfoNames: () => names,
            characters: [], world_names: names, saveSettingsDebounced() { window.saves++; } };
        window.SillyTavern = { getContext: () => ctx };
        window.saves = 0;
        window.cfg = settings;
        window.host = await import('/src/host.js');
        window.store = await import('/src/favorite-store.js');
        window.session = (await import('/src/stitch-draft.js')).getStitchSessionStore();
        const { bindPanelCallbacks } = await import('/src/panel-window.js');
        const classification = classifyWorldbooks({ worldNames: names, settings, bindingMap: new Map() });
        bindPanelCallbacks({ getState: () => ({ settings, classification }), onMutation: async () => { window.saves++; } });
        if (favorites.length) {
            const result = await store.ensureFavoriteStoreLoadedAndMigrated(settings);
            if (!result.ok) throw new Error(result.error);
        }
        const { loadWorkbenchStyles } = await import('/src/workbench-styles.js');
        await loadWorkbenchStyles('stitch');
        const { openWorldbookStitchModal } = await import('/src/panel-stitch.js');
        openWorldbookStitchModal(mode === 'library' ? { leftKind: 'favorites' } : { leftBook: 'A' });
    }, mode);
    await page.locator(mode === 'library' ? libraryStar : remove).waitFor();
    writes.length = 0;
    return { page, writes, books };
}

async function snapshot({ page, writes }) {
    const state = await page.evaluate(async () => {
        await store.loadFavoriteStoreOnDemand();
        return { drafts: [...session.drafts], history: session.undoStack, favorites: cfg.favoriteEntries, saves };
    });
    return { ...state, writes: [...writes] };
}

async function stale(f) {
    const before = await snapshot(f);
    await f.page.locator(undo).click();
    assert.equal(await f.page.locator(undo).count(), 0);
    assert.deepEqual(await snapshot(f), before);
}

async function selectBook(page, name) {
    // The virtualized picker materializes a native option only when selected.
    await page.locator('[data-target-select="left"]').evaluate((select, name) => {
        if (![...select.options].some(o => o.value === name)) select.add(new Option(name, name));
        select.value = name;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }, name);
    await page.waitForFunction(name => document.querySelector('[data-toggle-expand="left"][data-uid="1"]')?.textContent.includes(name + '1'), name);
}

async function deleteA(page) {
    await page.locator(remove).click();
    await page.locator(undo).waitFor();
    assert.equal(await page.locator(remove).count(), 0);
    assert.equal(await page.locator('.wbo-undo-banner').count(), 1);
}

test('A delete, switch to B with history, old banner cannot touch either draft or consume B history', async t => {
    const f = await fixture(t);
    const { page } = f;
    await selectBook(page, 'B');
    await page.locator(toggle).click();
    await page.locator(history).waitFor();
    await selectBook(page, 'A');
    await deleteA(page);
    await selectBook(page, 'B');
    assert.equal((await snapshot(f)).history.length, 2);
    await stale(f);
    await page.locator(history).click();
    assert.deepEqual((await snapshot(f)).history.map(r => r.targetName), ['A']);
    assert.deepEqual(f.writes, []);
});

for (const scenario of ['edit', 'edit then undo', 'save', 'manual undo', 'rebuild', 'replaced record', 'round trip', 'inline']) {
    test('A delete refuses stale banner after ' + scenario, async t => {
        const f = await fixture(t);
        const { page } = f;
        if (scenario === 'manual undo') await page.locator(toggle).click();
        await deleteA(page);
        if (scenario.startsWith('edit')) {
            await page.locator(toggle).click();
            assert.equal((await snapshot(f)).history.length, 2);
            if (scenario === 'edit then undo') await page.locator(history).click();
        } else if (scenario === 'save') {
            await page.locator('[data-save-draft="left"]').click();
            await page.waitForFunction(() => session.undoStack.length === 0);
            assert.deepEqual(f.writes, ['A']);
            assert.equal(f.books.get('A').entries[0], undefined);
        } else if (scenario === 'manual undo') {
            await page.locator(history).click();
            await page.locator(remove).waitFor();
            assert.equal((await snapshot(f)).history.length, 1);
        } else if (scenario === 'rebuild') {
            await page.evaluate(() => session.drafts.set('worldbook::A', structuredClone(session.drafts.get('worldbook::A'))));
        } else if (scenario === 'replaced record') {
            await page.evaluate(() => { session.undoStack[0] = structuredClone(session.undoStack[0]); });
        } else if (scenario === 'round trip') {
            await selectBook(page, 'B');
            await selectBook(page, 'A');
        } else {
            await page.locator('[data-toggle-expand="left"][data-uid="1"]').click();
            await page.locator('[data-entry-wrap="left"] [data-ie-adv-toggle]').click();
            await page.locator('[data-entry-wrap="left"] [data-ie-field="title"]').fill('edited');
        }
        await stale(f);
    });
}

test('fresh undo restores A exactly once and ordinary Chrono Toast waits behind the banner', async t => {
    const f = await fixture(t);
    const { page } = f;
    await deleteA(page);
    await page.evaluate(() => host.showToast('info', 'normal'));
    assert.equal(await page.locator('.wbo-chrono-toast').count(), 0);
    await page.locator(undo).click();
    await page.locator(remove).waitFor();
    await page.locator('.wbo-chrono-toast').waitFor();
    assert.equal((await snapshot(f)).history.length, 0);
    assert.deepEqual(f.writes, []);
});

for (const scenario of ['star', 'picker', 'recreated', 'partial batch', 'group']) {
    test('favorite library ' + scenario + ' uses one banner and actual restored count', async t => {
        const f = await fixture(t, 'library');
        const { page } = f;
        if (scenario === 'partial batch') {
            await page.locator('[data-toggle-multi-all]').click();
            await page.locator('[data-select-all="left"]').click();
            await page.locator('[data-batch-delete="left"]').click();
        } else if (scenario === 'picker') {
            await page.locator('[data-fav-group-edit="left"][data-fav-id="f0"]').click();
            await page.locator('[data-fav-picker-remove]').click();
        } else {
            await page.locator(libraryStar).click();
        }
        await page.locator(undo).waitFor();
        const removed = await snapshot(f);
        assert.equal(removed.history.length, 0);
        assert.equal(removed.favorites.length, scenario === 'partial batch' ? 0 : 2);
        assert.equal(removed.writes.length, 1);
        assert.ok(!['A', 'B'].includes(removed.writes[0]));
        if (scenario === 'group') {
            await page.locator('[data-fav-group-pill="left"][data-fav-group-id="g"]').click();
            await page.locator('[data-entry-star="left"][data-uid="f1"]').waitFor({ state: 'detached' });
            await stale(f);
            return;
        }
        if (scenario === 'recreated' || scenario === 'partial batch') {
            await page.evaluate(() => cfg.favoriteEntries.push({ id: 'f0', title: 'new', sourceName: 'A', sourceUid: '0', sourceKind: 'worldbook', content: 'new' }));
        }
        if (scenario === 'recreated') {
            await stale(f);
            assert.match(await page.locator('.wbo-chrono-toast').textContent(), /已恢复 0 条收藏/);
            return;
        }
        await page.locator(undo).evaluate(button => { button.click(); button.click(); });
        const count = scenario === 'partial batch' ? 2 : 1;
        assert.match(await page.locator('.wbo-chrono-toast').textContent(), new RegExp('已恢复 ' + count + ' 条收藏'));
        const restored = await snapshot(f);
        assert.equal(restored.writes.length, 2);
        assert.deepEqual(restored.favorites.map(x => x.id).sort(), ['f0', 'f1', 'f2']);
        if (count === 2) assert.equal(restored.favorites.find(x => x.id === 'f0').title, 'new');
        assert.equal(restored.history.length, 0);
    });
}

for (const scenario of ['restore', 'edit', 'save', 'rebuild', 'new ID']) {
    test('source unstar with ' + scenario, async t => {
        const f = await fixture(t, 'source');
        const { page } = f;
        if (scenario === 'save') await page.locator(toggle).click();
        await page.locator(star).click();
        await page.locator(undo).waitFor();
        assert.equal((await snapshot(f)).favorites.length, 2);
        if (scenario === 'restore') {
            await page.locator(undo).click();
            assert.equal((await snapshot(f)).favorites.length, 3);
            assert.equal(await page.locator(star).getAttribute('aria-pressed'), 'true');
            return;
        }
        if (scenario === 'edit') await page.locator(toggle).click();
        if (scenario === 'save') {
            await page.locator('[data-save-draft="left"]').click();
            await page.waitForFunction(() => session.undoStack.length === 0);
            assert.ok(f.writes.includes('A'));
        }
        if (scenario === 'rebuild') {
            await page.evaluate(() => session.drafts.set('worldbook::A', structuredClone(session.drafts.get('worldbook::A'))));
        }
        if (scenario === 'new ID') await page.locator(star).click();
        await stale(f);
    });
}
