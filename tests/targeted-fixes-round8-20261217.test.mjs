import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { installMockNativeFilterDom } from './core-prelude.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

test('gallery replacement reader accepts only original PNG cards with character metadata', async () => {
    const { readReplacementCardFile } = await import('../src/character-replace-card.js');
    const card = { spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Hero', extensions: {}, character_book: { entries: [] } } };
    const signature = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const makeChunk = (type, data) => {
        const blob = new Uint8Array(12 + data.length);
        new DataView(blob.buffer).setUint32(0, data.length);
        blob.set(Buffer.from(type), 4);
        blob.set(data, 8);
        new DataView(blob.buffer).setUint32(blob.length - 4, crc32(blob.subarray(4, blob.length - 4)));
        return blob;
    };
    const data = Buffer.from('chara\0' + Buffer.from(JSON.stringify(card)).toString('base64'));
    const file = new File([signature, makeChunk('tEXt', data), makeChunk('IEND', Buffer.alloc(0))], 'photo.png', { type: 'image/png' });
    const preview = await readReplacementCardFile(file);
    assert.equal(preview.format, 'png');
    assert.equal(preview.card.data.name, 'Hero');
    await assert.rejects(readReplacementCardFile(new File([JSON.stringify(card)], 'card.json', { type: 'application/json' })), /PNG/);
    await assert.rejects(readReplacementCardFile(new File([JSON.stringify(card)], 'card.jpg', { type: 'image/jpeg' })), /PNG/);
    await assert.rejects(readReplacementCardFile(new File([signature, makeChunk('IEND', Buffer.alloc(0))], 'empty.png', { type: 'image/png' })), /PNG/);
});

test('gallery picker handler commits replacement directly without opening comparison', () => {
    const panel = read('src/panel-character-replace.js');
    const start = panel.indexOf("imageInputInControls?.addEventListener('change'");
    assert.ok(start > 0);
    const end = panel.indexOf('}, { signal: dialogSignal });', start);
    assert.ok(end > start);
    const handler = panel.slice(start, end + '}, { signal: dialogSignal });'.length);
    assert.match(handler, /const incoming = await readReplacementCardFile\(file\);/);
    assert.match(handler, /await commitReplacementImage\(avatar, incoming\);/);
    assert.match(handler, /setPickerBusy\(true\);/);
    assert.match(handler, /status\.textContent = '正在用相册角色卡替换…';/);
    assert.match(handler, /if \(dialog\.open\) dialog\.close\(\);/);
    assert.match(handler, /showToast\('success', '已用相册角色卡替换原角色。'\);/);
    assert.match(handler, /catch \(err\) \{\s*status\.textContent = err\?\.message \|\|/);
    assert.match(handler, /finally \{\s*setPickerBusy\(false\);/);
    assert.doesNotMatch(handler, /preparePreview|openReplacementComparison/);

    const importStart = panel.indexOf("importInput.addEventListener('change'");
    const importEnd = panel.indexOf('}, { signal: dialogSignal });', importStart);
    const importHandler = panel.slice(importStart, importEnd);
    assert.match(importHandler, /preparePreview\(avatar, file\)/);
    assert.match(importHandler, /openReplacementComparison\(dialog, avatar, dialogSignal, preview\)/);
    assert.match(read('src/character-replace-host.js'), /export async function commitReplacementImage\(avatar, incoming\)/);
});

test('commitReplacementImage uploads the gallery file and refreshes the original character', async () => {
    const dom = installMockNativeFilterDom({ innerWidth: 1024, innerHeight: 860 });
    const prevST = globalThis.SillyTavern;
    const prevFetch = globalThis.fetch;
    try {
        const avatar = 'hero.png';
        let selected = 0;
        let worldRefreshes = 0;
        let characterRefreshes = 0;
        let openedChat = '';
        let importPayload = null;
        const ctx = {
            characters: [{ avatar, name: 'Hero', chat: 'chat-1.json' }],
            characterId: 0,
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
            getCharacters: async () => { characterRefreshes += 1; return ctx.characters; },
            updateWorldInfoList: async () => { worldRefreshes += 1; },
            selectCharacterById: async (id) => { selected = id; },
            openCharacterChat: async (name) => { openedChat = name; },
        };
        globalThis.SillyTavern = { getContext: () => ctx };
        globalThis.fetch = async (url, init = {}) => {
            if (String(url).includes('/api/characters/import')) {
                importPayload = init.body;
                return {
                    ok: true, status: 200,
                    text: async () => JSON.stringify({ file_name: avatar }),
                };
            }
            return { ok: true, status: 200, json: async () => ({}), text: async () => '{}' };
        };
        const { commitReplacementImage } = await import('../src/character-replace-host.js');
        const incoming = { format: 'png', file: new File(['png'], 'photo.png', { type: 'image/png' }) };
        const result = await commitReplacementImage(avatar, incoming);
        assert.equal(result.chatRestored, true);
        assert.equal(importPayload instanceof FormData, true);
        assert.equal(importPayload.get('preserved_name'), avatar);
        assert.equal(importPayload.get('file_type'), 'png');
        assert.equal(importPayload.get('avatar')?.name, 'photo.png');
        assert.equal(selected, 0);
        assert.equal(openedChat, 'chat-1.json');
        assert.equal(worldRefreshes, 1);
        assert.equal(characterRefreshes, 1);
    } finally {
        globalThis.SillyTavern = prevST;
        globalThis.fetch = prevFetch;
        dom.restore();
    }
});
