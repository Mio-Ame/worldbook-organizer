import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { installMockNativeFilterDom } from './core-prelude.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const clone = (value) => JSON.parse(JSON.stringify(value));
const jsonResponse = (data, init = {}) => ({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    json: async () => clone(data),
    text: async () => JSON.stringify(data),
});

function walkJsFiles(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walkJsFiles(full));
        else if (entry.name.endsWith('.js')) out.push(full);
    }
    return out;
}

function makeReplacementHarness({
    card,
    worldbooks = new Map(),
    extraCharacters = [],
    cachedCharBindings = {},
    personaDescriptions = {},
    personas = {},
    selectedGlobalWorlds = [],
    failImport = false,
    failRollback = false,
}) {
    let currentCard = clone(card);
    let saveCalls = 0;
    const ctx = {
        characterId: 0,
        characters: [currentCard, ...clone(extraCharacters)],
        extensionSettings: { worldbook_organizer: { cachedCharBindings } },
        powerUserSettings: { persona_descriptions: personaDescriptions, personas },
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        getWorldInfoNames: () => [...worldbooks.keys()],
        getCharacters: async () => ctx.characters,
        convertCharacterBook: (book) => book,
        saveWorldInfo: async (name, payload) => {
            saveCalls += 1;
            if (failRollback && saveCalls >= 2) throw new Error('disk write denied');
            worldbooks.set(name, clone(payload));
        },
        updateWorldInfoList: async () => {},
    };
    const worldInfoSelect = document.createElement('select');
    worldInfoSelect.id = 'world_info';
    for (const name of selectedGlobalWorlds) {
        const opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name;
        opt.selected = true;
        worldInfoSelect.appendChild(opt);
    }
    document.body.appendChild(worldInfoSelect);

    globalThis.SillyTavern = { getContext: () => ctx };
    globalThis.fetch = async (url, init = {}) => {
        const p = String(url);
        const body = typeof init.body === 'string' ? JSON.parse(init.body) : {};
        if (p.includes('/api/characters/get')) return jsonResponse(clone(currentCard));
        if (p.includes('/api/worldinfo/list')) return jsonResponse([...worldbooks.keys()].map((file_id) => ({ file_id })));
        if (p.includes('/api/worldinfo/get')) {
            return worldbooks.has(body.name)
                ? jsonResponse(worldbooks.get(body.name))
                : jsonResponse(null, { ok: false, status: 404 });
        }
        if (p.includes('/api/settings/get')) return jsonResponse({ world_names: [...worldbooks.keys()] });
        if (p.includes('/api/characters/import')) {
            if (failImport) return jsonResponse({ error: 'import boom' }, { ok: false, status: 500 });
            return jsonResponse({ avatar_url: `/characters/${card.avatar}`, replaced: true });
        }
        return jsonResponse({ ok: true });
    };
    return {
        ctx,
        worldbooks,
        get saveCalls() { return saveCalls; },
    };
}

function makeIncoming(name, bookName) {
    const card = {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name,
            extensions: {},
            character_book: { name: bookName, entries: [{ id: 0, keys: ['k'], content: 'new body' }] },
        },
    };
    return {
        format: 'json',
        file: new File([JSON.stringify(card)], `${name}.json`, { type: 'application/json' }),
        card,
    };
}

test('P0-1: replacementBookBindingState checks cached shallow owners, persona bindings, global books and unscanned shallow cards', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const avatar = 'card-a.png';
    const card = { avatar, name: 'CardA', chat: 'c1', data: { name: 'CardA', extensions: { world: 'BookA' } } };
    try {
        const { replacementBookBindingState } = await import('../src/character-replace-host.js');

        // 1. Shallow card with cached shared primary owner -> cannot overwrite, sharedCount === 1
        makeReplacementHarness({
            card,
            worldbooks: new Map([['BookA', { entries: {} }]]),
            extraCharacters: [{ avatar: 'card-b.png', name: 'CardB', shallow: true }],
            cachedCharBindings: { 'card-b.png': { scanned: true, primary: 'BookA' } },
        });
        assert.deepEqual(replacementBookBindingState(avatar, 'BookA', true, card), {
            boundBookCanOverwrite: false,
            boundBookSharedOwnerCount: 1,
        });

        // 2. Persona binding -> cannot overwrite
        dom.doc.getElementById('world_info')?.remove();
        makeReplacementHarness({
            card,
            worldbooks: new Map([['BookA', { entries: {} }]]),
            personaDescriptions: { 'p1.png': { lorebook: 'booka' } },
            personas: { 'p1.png': 'PersonaOne' },
        });
        assert.deepEqual(replacementBookBindingState(avatar, 'BookA', true, card), {
            boundBookCanOverwrite: false,
            boundBookSharedOwnerCount: 0,
        });

        // 3. Active global worldbook -> cannot overwrite
        dom.doc.getElementById('world_info')?.remove();
        makeReplacementHarness({
            card,
            worldbooks: new Map([['BookA', { entries: {} }]]),
            selectedGlobalWorlds: ['BookA'],
        });
        assert.deepEqual(replacementBookBindingState(avatar, 'BookA', true, card), {
            boundBookCanOverwrite: false,
            boundBookSharedOwnerCount: 0,
        });

        // 4. Unscanned shallow card -> fail-closed (cannot overwrite)
        dom.doc.getElementById('world_info')?.remove();
        makeReplacementHarness({
            card,
            worldbooks: new Map([['BookA', { entries: {} }]]),
            extraCharacters: [{ avatar: 'card-c.png', name: 'CardC', shallow: true }],
            cachedCharBindings: {},
        });
        assert.deepEqual(replacementBookBindingState(avatar, 'BookA', true, card), {
            boundBookCanOverwrite: false,
            boundBookSharedOwnerCount: 0,
        });

        // 5. Scanned unrelated shallow card -> exclusive, can overwrite
        dom.doc.getElementById('world_info')?.remove();
        makeReplacementHarness({
            card,
            worldbooks: new Map([['BookA', { entries: {} }]]),
            extraCharacters: [{ avatar: 'card-d.png', name: 'CardD', shallow: true }],
            cachedCharBindings: { 'card-d.png': { scanned: true, primary: 'BookOther' } },
        });
        assert.deepEqual(replacementBookBindingState(avatar, 'BookA', true, card), {
            boundBookCanOverwrite: true,
            boundBookSharedOwnerCount: 0,
        });
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('P0-2: commitReplacementCard rolls back rawOldBook on overwrite import failure and reports rollback errors', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const avatar = 'rollback.png';
    const card = { avatar, name: 'CardR', chat: 'c1', data: { name: 'CardR', extensions: { world: 'BookR' } } };
    const oldBook = { entries: { 0: { uid: 0, comment: 'orig', content: 'original content' } } };
    try {
        const { readReplacementWorldbook, commitReplacementCard } = await import('../src/character-replace-host.js');
        const incoming = makeIncoming('CardRNew', 'IncomingR');

        // Rollback succeeds
        const okHarness = makeReplacementHarness({
            card,
            worldbooks: new Map([['BookR', clone(oldBook)]]),
            failImport: true,
        });
        const source1 = await readReplacementWorldbook(avatar, incoming);
        let caught1 = null;
        try {
            await commitReplacementCard(source1, incoming, {
                entries: { 0: { uid: 0, comment: 'new', content: 'overwritten content' } },
            }, { overwriteBoundBook: true });
        } catch (err) {
            caught1 = err;
        }
        assert.ok(caught1);
        assert.equal(caught1.rolledBack, true);
        assert.match(caught1.message, /已自动恢复原世界书/);
        assert.equal(okHarness.worldbooks.get('BookR').entries['0'].content, 'original content');
        assert.equal(okHarness.saveCalls, 2);

        // Rollback fails
        dom.doc.getElementById('world_info')?.remove();
        makeReplacementHarness({
            card,
            worldbooks: new Map([['BookR', clone(oldBook)]]),
            failImport: true,
            failRollback: true,
        });
        const source2 = await readReplacementWorldbook(avatar, incoming);
        let caught2 = null;
        try {
            await commitReplacementCard(source2, incoming, {
                entries: { 0: { uid: 0, comment: 'new', content: 'overwritten content' } },
            }, { overwriteBoundBook: true });
        } catch (err) {
            caught2 = err;
        }
        assert.ok(caught2);
        assert.equal(caught2.rolledBack, false);
        assert.match(caught2.message, /自动回滚失败，请手动核对/);
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});

test('P0-3: persistPresetPayload defaults unknown active preset writes to /api/presets/save and syncs cache', async () => {
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    const presetData = { prompts: [{ identifier: 'p1', name: 'P1', content: 'v1', role: 'system', enabled: true }], prompt_order: [] };
    const patchedData = { prompts: [{ identifier: 'p1', name: 'P1', content: 'v2', role: 'system', enabled: true }], prompt_order: [] };
    const presetList = { preset_names: ['Alpha'], presets: [clone(presetData)] };
    let pmSaveCalls = 0;
    let httpSaves = 0;
    let activePreset = '';
    globalThis.SillyTavern = {
        getContext: () => ({
            getPresetManager: () => ({
                getSelectedPresetName: () => activePreset,
                getAllPresets: () => ['Alpha'],
                getPresetList: () => presetList,
                getCompletionPresetByName: (name) => (name === 'Alpha' ? presetList.presets[0] : null),
                savePreset: async () => { pmSaveCalls += 1; },
            }),
            saveSettingsDebounced: () => {},
        }),
    };
    globalThis.fetch = async (url, init = {}) => {
        const p = String(url);
        const body = init.body ? JSON.parse(init.body) : {};
        if (p === '/api/presets/get') return jsonResponse({ preset: clone(presetData) });
        if (p === '/api/settings/get') return jsonResponse({ openai_setting_names: ['Alpha'], openai_settings: [JSON.stringify(presetData)] });
        if (p === '/api/presets/save') {
            httpSaves += 1;
            assert.equal(body.name, 'Alpha');
            return jsonResponse({ name: body.name });
        }
        return jsonResponse({});
    };
    try {
        const { restoreTargetNativeSnapshotDirect } = await import('../src/host-preset.js');
        // Unknown activeName -> bypass pm.savePreset, use HTTP save + syncPresetManagerCacheEntry
        const unknownRes = await restoreTargetNativeSnapshotDirect('preset', 'Alpha', clone(patchedData), {
            expectedBase: clone(presetData),
        });
        assert.equal(unknownRes.ok, true);
        assert.equal(pmSaveCalls, 0);
        assert.equal(httpSaves, 1);
        assert.equal(presetList.presets[0].prompts[0].content, 'v2');

        // Known activeName === target -> use pm.savePreset
        activePreset = 'Alpha';
        const activeRes = await restoreTargetNativeSnapshotDirect('preset', 'Alpha', clone(patchedData), {
            expectedBase: clone(presetData),
        });
        assert.equal(activeRes.ok, true);
        assert.equal(pmSaveCalls, 1);
        assert.equal(httpSaves, 1);
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
    }
});

test('P1-4: dedup delete confirmation only re-enables controls newly disabled by freeze pass', () => {
    const src = read('src/panel-dedup.js');
    assert.match(src, /const frozenControls = \[\];\s*confirmModal\.querySelectorAll\('input, select'\)\.forEach\(\(input\) => \{\s*if \(!input\.disabled\) \{\s*input\.disabled = true;\s*frozenControls\.push\(input\);\s*\}\s*\}\);/);
    assert.match(src, /frozenControls\.forEach\(\(input\) => \{ input\.disabled = false; \}\);/);
});

test('P1-5: worldbook import fallback passes expectedExistingName only for overwrite files', () => {
    const src = read('src/worldbook-import-protect.js');
    assert.match(src, /const overwriteFiles = new WeakSet\(\);[\s\S]*?if \(policy === 'overwrite'\) \{\s*overwriteFiles\.add\(conflict\.file\);\s*toForward\.push\(conflict\.file\);\s*\}/);
    assert.match(src, /const saveOptions = overwriteFiles\.has\(file\)\s*\?\s*\{\s*deferRefresh: true,\s*expectedExistingName: baseName\s*\}\s*:\s*\{\s*deferRefresh: true\s*\};/);
});

test('P1-6: openDatabaseMemoryCreatedDialog blocks close while actionInFlight is true', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    try {
        const { openDatabaseMemoryCreatedDialog } = await import('../src/panel-db-cleanup.js');
        let releaseUnbind = null;
        const { overlay, modal } = openDatabaseMemoryCreatedDialog('MemoryBook', {
            avatar: 'hero.png',
            toast: () => {},
            unbindExtra: () => new Promise((resolve) => { releaseUnbind = resolve; }),
            deleteBook: async (names) => ({ deleted: [...names], failed: [] }),
            getAppSettings: () => ({}),
            saveAppSettings: async () => {},
        });
        const undoBtn = modal.querySelector('[data-db-memory-undo]');
        undoBtn.click();
        assert.equal(undoBtn.disabled, true);
        // Attempting to close via overlay click or close button while undo is in-flight must keep modal open
        overlay?.dispatchEvent(new dom.MockEvent('click', { bubbles: true }));
        modal.querySelector('.wbo-modal-close')?.click();
        assert.ok(document.querySelector('.wbo-db-memory-created-modal'));
        releaseUnbind?.({ ok: true });
        for (let i = 0; i < 30 && document.querySelector('.wbo-db-memory-created-modal'); i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.equal(document.querySelector('.wbo-db-memory-created-modal'), null);
    } finally {
        dom.restore();
    }
});

test('P1-7: index.js and src/**/*.js allow only the named copy gateway exception', () => {
    const files = [path.join(ROOT, 'index.js'), ...walkJsFiles(path.join(ROOT, 'src'))];
    const hits = [];
    for (const file of files) {
        const content = fs.readFileSync(file, 'utf8');
        if (/\bexecCommand\b/.test(content)) hits.push(path.relative(ROOT, file).split(path.sep).join('/'));
    }
    assert.deepEqual(hits, ['src/host.js']);
    const host = read('src/host.js');
    const gateway = host.match(/^export async function copyTextToClipboard\(text\) \{\r?\n([\s\S]*?)^\}/m)?.[1];
    assert.ok(gateway);
    assert.equal((host.match(/\bexecCommand\b/g) || []).length, 1);
    assert.match(gateway, /^[ \t]*return document\.execCommand\('copy'\) === true;[ \t]*\r?$/m);
});

const HARDCODED_COLOR_RE = /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/;

function extractSemanticCssSection(css, { startAnchor, endAnchor, label }) {
    const startMatch = css.match(startAnchor);
    assert.ok(startMatch && typeof startMatch.index === 'number', `Missing start anchor for ${label}`);
    const afterStart = css.slice(startMatch.index);
    const endMatch = afterStart.match(endAnchor);
    assert.ok(endMatch && typeof endMatch.index === 'number' && endMatch.index > 0, `Missing end anchor for ${label}`);
    return afterStart.slice(0, endMatch.index);
}

function assertP18AndP19CssGuards({ baseCss, respCss, nativeViewCss }) {
    const supportsBlock = baseCss.match(/@supports \(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\) \{([\s\S]*?)\r?\n\}/);
    assert.ok(supportsBlock, 'Missing @supports backdrop-filter block in styles/10-base-window.css');
    const secHeadRule = supportsBlock[1].match(/\.wbo-mp-popover\[data-wbo-palette="host"\] \.wbo-mp-sec-head\s*\{([^}]*)\}/);
    assert.ok(secHeadRule, 'Missing host palette .wbo-mp-sec-head rule inside @supports');
    assert.match(secHeadRule[1], /backdrop-filter:\s*none !important;/);
    assert.doesNotMatch(supportsBlock[1], /\.wbo-mp-popover\[data-wbo-palette="host"\] #wbo-mp-list \.wbo-mp-sec-head/);

    const respEnhancedSection = extractSemanticCssSection(respCss, {
        startAnchor: /^\[data-wbo-enhanced-style\] \.wbo-pop-filter-bar\s*\{/m,
        endAnchor: /^\.wbo-global-search\s*\{/m,
        label: 'styles/60-responsive-media.css enhanced selector section',
    });
    assert.doesNotMatch(respEnhancedSection, /\.gr-|#gr-global-dropdown-container/);
    assert.doesNotMatch(respEnhancedSection, HARDCODED_COLOR_RE);

    const baseHostPaletteSection = extractSemanticCssSection(baseCss, {
        startAnchor: /^\.wbo-mp-popover\[data-wbo-palette="host"\] \.wbo-mp-top,/m,
        endAnchor: /^\.wbo-mp-popover\[data-wbo-fixed-host-texture\] #wbo-mp-pills > \.wbo-pill\.is-active\s*\{/m,
        label: 'styles/10-base-window.css host palette section',
    });
    assert.doesNotMatch(baseHostPaletteSection, HARDCODED_COLOR_RE);

    const nativeSwitchCheckedSection = extractSemanticCssSection(nativeViewCss, {
        startAnchor: /^\.weg-native-entry-switch\[aria-checked="true"\] > \.weg-native-entry-track\s*\{/m,
        endAnchor: /^@media \(max-width: 680px\)\s*\{/m,
        label: 'src/entry-groups/native-view.css checked switch section',
    });
    assert.doesNotMatch(nativeSwitchCheckedSection, HARDCODED_COLOR_RE);
}

test('P1-8 & P1-9: single-layer dropdown sticky headers, decoupled enhanced selectors, and zero hardcoded colors', () => {
    assertP18AndP19CssGuards({
        baseCss: read('styles/10-base-window.css'),
        respCss: read('styles/60-responsive-media.css'),
        nativeViewCss: read('src/entry-groups/native-view.css'),
    });
});

test('P1-8 & P1-9 semantic anchor guards: survive blank-line shifts and reject injected forbidden tokens', () => {
    const baseCss = read('styles/10-base-window.css');
    const respCss = read('styles/60-responsive-media.css');
    const nativeViewCss = read('src/entry-groups/native-view.css');

    // Positive: prepending and inserting blank lines shifts all line numbers without breaking semantic guards
    const pad = '\n'.repeat(120);
    assert.doesNotThrow(() => assertP18AndP19CssGuards({
        baseCss: pad + baseCss.replace('.wbo-mp-popover[data-wbo-palette="host"] #wbo-mp-list,', '\n\n\n.wbo-mp-popover[data-wbo-palette="host"] #wbo-mp-list,'),
        respCss: pad + respCss.replace('[data-wbo-enhanced-style] .wbo-dd-group-head {', '\n\n\n[data-wbo-enhanced-style] .wbo-dd-group-head {'),
        nativeViewCss: pad + nativeViewCss.replace('#weg-native-group-enabled[aria-checked="true"]', '\n\n\n#weg-native-group-enabled[aria-checked="true"]'),
    }));

    // Negative 1: injected .gr- selector in enhanced selector section must fail
    assert.throws(() => assertP18AndP19CssGuards({
        baseCss,
        respCss: respCss.replace(
            '[data-wbo-enhanced-style] .wbo-dd-group-note {',
            '.gr-option { display: block; }\n[data-wbo-enhanced-style] .wbo-dd-group-note {',
        ),
        nativeViewCss,
    }));

    // Negative 2: injected hardcoded hex color in enhanced selector section must fail
    assert.throws(() => assertP18AndP19CssGuards({
        baseCss,
        respCss: respCss.replace(
            '[data-wbo-enhanced-style] .wbo-dd-group-note {',
            '[data-wbo-enhanced-style] .wbo-dd-group-note { color: #ff00aa; }\n[data-wbo-enhanced-style] .wbo-dd-group-note {',
        ),
        nativeViewCss,
    }));

    // Negative 3: injected hardcoded rgba() color in host palette section must fail
    assert.throws(() => assertP18AndP19CssGuards({
        baseCss: baseCss.replace(
            '.wbo-mp-popover[data-wbo-palette="host"] #wbo-mp-list .wbo-mp-bare-sec,',
            '.wbo-mp-popover[data-wbo-palette="host"] .wbo-mp-injected { background: rgba(1, 2, 3, 0.5); }\n.wbo-mp-popover[data-wbo-palette="host"] #wbo-mp-list .wbo-mp-bare-sec,',
        ),
        respCss,
        nativeViewCss,
    }));

    // Negative 4: injected hardcoded hsl() color in native checked switch section must fail
    assert.throws(() => assertP18AndP19CssGuards({
        baseCss,
        respCss,
        nativeViewCss: nativeViewCss.replace(
            '#weg-native-group-enabled:disabled {',
            '#weg-native-group-enabled.wbo-injected { background: hsl(120, 50%, 50%); }\n#weg-native-group-enabled:disabled {',
        ),
    }));

    // Negative 5: missing semantic anchor must fail closed
    assert.throws(() => assertP18AndP19CssGuards({
        baseCss,
        respCss: respCss.replace('[data-wbo-enhanced-style] .wbo-pop-filter-bar {', '/* anchor removed */'),
        nativeViewCss,
    }), /Missing start anchor/);
});

test('P2-3: search options popover applies panel font after theme class', () => {
    const src = read('src/panel-search-view.js');
    const popSrc = read('src/anchored-popover.js');
    assert.match(src, /openAnchoredPopover\([\s\S]*?applyFont:\s*true/);
    assert.match(popSrc, /applyThemeClass\(pop\);[\s\S]*?applyPanelFontToElement\(pop\);/);
});
