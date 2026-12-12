import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const suite = process.env.WBO_E2E_SUITE;
if (!suite) throw new Error('Set WBO_E2E_SUITE to the retained browser regression suite');
const load = name => import(pathToFileURL(resolve(suite, 'lib', name)).href);
const { createMockStServer } = await load('mock-server.mjs');
const { VIEWPORTS, launchEdgeCdp } = await load('cdp.mjs');
const { createDefaultSeed } = await load('fixtures.mjs');
const { resetAndBoot, waitForCondition, getServerState } = await load('assert-helpers.mjs');

test('mobile replacement preview uses stitch diff and keeps writes behind explicit confirmation', { timeout: 45000 }, async t => {
    const server = createMockStServer();
    const base = await server.start();
    t.after(() => server.stop());
    const modulePath = '/scripts/extensions/third-party/worldbook-organizer/src/panel-character-replace.js';
    assert.deepEqual(Buffer.from(await fetch(base + modulePath).then(res => res.arrayBuffer())), await readFile(resolve('src/panel-character-replace.js')));
    const cdp = await launchEdgeCdp();
    t.after(() => cdp.close());
    await resetAndBoot(cdp, base, { viewport: VIEWPORTS.mobile, seed: createDefaultSeed({
        characters: [{ avatar: 'old.png', name: '旧卡', chat: '原聊天', data: { name: '旧卡', extensions: { world: '旧书' } } }],
        characterId: 0, selected_world_info: [],
        worldbooks: { 旧书: { entries: { 0: { uid: 0, comment: '旧稿', content: '旧正文', key: ['旧触发'] } } } },
    }) });
    await cdp.evalFn(() => {
        const menu = document.createElement('select');
        document.getElementById('char-management-dropdown')?.remove();
        menu.id = 'char-management-dropdown';
        menu.append(new Option('替换角色'));
        menu.options[0].id = 'replace_update';
        document.body.append(menu);
        window.openFixtureReplace = () => {
            menu.dispatchEvent(new Event('change', { bubbles: true }));
            const dialog = document.createElement('dialog');
            dialog.className = 'wbo-replace-fixture';
            dialog.innerHTML = '<h3>替换角色</h3><div class="popup-controls"><div class="menu_button">替换为 URL</div><div class="menu_button">替换为文件</div><div class="menu_button popup-button-cancel">否</div></div>';
            dialog.querySelector('.popup-button-cancel').addEventListener('click', () => dialog.close());
            document.body.append(dialog);
            dialog.showModal();
        };
        window.pickFixtureCard = () => {
            const card = {
                spec: 'chara_card_v2', spec_version: '2.0',
                data: { name: '新版角色', extensions: {}, character_book: { name: '新书', entries: [
                    { id: 0, keys: ['新触发'], comment: '新稿', content: '新正文', enabled: true, insertion_order: 100 },
                ] } },
            };
            const transfer = new DataTransfer();
            transfer.items.add(new File([JSON.stringify(card)], '新版.json', { type: 'application/json' }));
            const input = document.querySelector('[data-wbo-replace-file]');
            input.files = transfer.files;
            input.dispatchEvent(new Event('change', { bubbles: true }));
        };
        window.confirm = () => true;
        window.openFixtureReplace();
    });
    await waitForCondition(cdp, () => !!document.querySelector('[data-wbo-replace-compare]'));
    assert.deepEqual(await cdp.evalFn(() => {
        const button = document.querySelector('dialog[open] .popup-controls [data-wbo-replace-compare]');
        return [button?.previousElementSibling.textContent, button?.textContent, button?.nextElementSibling.textContent];
    }), ['替换为文件', '替换前对比世界书', '否']);
    await cdp.clickSelector('[data-wbo-replace-compare]');
    await cdp.evalFn(() => window.pickFixtureCard());
    await waitForCondition(cdp, () => !!document.querySelector('[data-diff-save]'));
    await cdp.clickSelector('[data-diff-ov="left-to-right"]');
    await waitForCondition(cdp, () => document.querySelector('[data-diff-field="right:content"]')?.value === '旧正文');
    assert.equal((await getServerState(base)).metrics.worldEditCalls.length, 0);
    await cdp.clickSelector('[data-wbo-replace-back]');
    assert.equal(await cdp.evalFn(() => document.querySelector('.wbo-replace-fixture').open
        && !document.querySelector('[data-wbo-replace-file]')), true);

    await cdp.clickSelector('[data-wbo-replace-compare]');
    await cdp.evalFn(() => window.pickFixtureCard());
    await waitForCondition(cdp, () => !!document.querySelector('[data-diff-next]:enabled'));
    await cdp.clickSelector('[data-diff-next]');
    await cdp.clickSelector('[data-diff-ov="right-to-left"]');
    await waitForCondition(cdp, () => document.querySelector('[data-diff-field="left:content"]')?.value === '新正文');
    assert.equal((await getServerState(base)).metrics.worldEditCalls.length, 0);
    await cdp.clickSelector('[data-wbo-replace-merge]:enabled');
    await waitForCondition(cdp, () => document.querySelector('[data-wbo-replace-status]').textContent === '旧世界书已保存，角色卡未替换。');
    const state = await getServerState(base);
    assert.equal(state.metrics.worldEditCalls.length, 1);
    assert.deepEqual(Object.values(state.worldbooks['旧书'].entries).map(entry => entry.content), ['旧正文', '新正文']);
    assert.equal(state.characters[0].name, '旧卡');
    await cdp.clickSelector('[data-wbo-replace-back]');
    await cdp.evalFn(() => {
        const originalContext = window.SillyTavern.getContext;
        window.SillyTavern.getContext = () => ({
            ...originalContext.call(window.SillyTavern),
            getCharacters: async () => {},
        });
        const originalFetch = window.fetch;
        window.fetch = async (resource, options) => {
            if (resource === '/api/characters/import') {
                window.replacement = {
                    target: options.body.get('preserved_name'),
                    format: options.body.get('file_type'),
                    card: JSON.parse(await options.body.get('avatar').text()),
                };
                return Response.json({ file_name: 'old' });
            }
            if (resource === '/api/characters/get' && window.replacement) {
                return Response.json({ ...window.replacement.card, avatar: 'old.png', name: '新版角色' });
            }
            if (resource === '/api/characters/edit') {
                throw new Error('Unexpected direct card write');
            }
            return originalFetch(resource, options);
        };
    });
    await cdp.clickSelector('[data-wbo-replace-compare]');
    await cdp.evalFn(() => window.pickFixtureCard());
    await waitForCondition(cdp, () => !!document.querySelector('[data-diff-ov="left-to-right"]:enabled'));
    await cdp.clickSelector('[data-diff-ov="left-to-right"]');
    await waitForCondition(cdp, () => document.querySelector('[data-diff-field="right:content"]')?.value === '旧正文');
    assert.equal((await getServerState(base)).metrics.worldEditCalls.length, 1);
    await cdp.clickSelector('[data-wbo-replace-confirm]:enabled');
    await waitForCondition(cdp, () => Boolean(window.replacement));
    await waitForCondition(cdp, () => !document.querySelector('.wbo-replace-fixture').open);
    const replacement = await cdp.evalFn(() => window.replacement);
    assert.equal(replacement.target, 'old.png');
    assert.equal(replacement.format, 'json');
    assert.equal(replacement.card.data.name, '新版角色');
    const merged = await getServerState(base);
    const mergedBook = merged.worldbooks[replacement.card.data.extensions.world];
    assert.deepEqual(Object.values(mergedBook.entries).map(entry => entry.content), ['新正文', '旧正文']);
    assert.equal(merged.metrics.worldEditCalls.length, 2);
    assert.deepEqual(cdp.getErrors().runtimeErrors, []);
});
