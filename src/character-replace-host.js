import {
    bindWorldbookToCharacter, ensureWorldInfoModule, fetchFullCharacterOnDemand, fetchWorldInfoUncached, getHostContext, getSettings,
    getWorldNames, openCharacterChatFile, withWorldbookWriteLock,
} from './host.js';
import { prepareReplacementFile } from './character-replace-card.js';

function contextCard(ctx) {
    const card = ctx?.characters?.[ctx.characterId ?? ctx.this_chid];
    return card?.avatar ? card : null;
}

export function currentReplacementAvatar() {
    return contextCard(getHostContext())?.avatar || '';
}

function worldNameOf(card) {
    return String(card?.data?.extensions?.world || '').trim();
}

async function readBoundWorldbook(name) {
    const payload = await fetchWorldInfoUncached(name);
    if (payload?.entries && typeof payload.entries === 'object') {
        if (Object.keys(payload.entries).length > 0) return payload;
        // WHY: Native /get also returns { entries: {} } when the file is missing.
        const headers = getHostContext()?.getRequestHeaders?.();
        let listing;
        try {
            const response = await fetch('/api/worldinfo/list', { method: 'POST', headers, body: '{}' });
            if (response.ok) listing = await response.json();
        } catch { /* The directory could not confirm that the empty book exists. */ }
        if (Array.isArray(listing) && listing.some(book => book.file_id === name)) return payload;
    }
    throw new Error(`无法读取旧卡绑定的世界书「${name}」。`);
}

export async function readReplacementWorldbook(avatar, incoming) {
    const ctx = getHostContext();
    const world = await ensureWorldInfoModule();
    const convert = ctx?.convertCharacterBook || world?.convertCharacterBook;
    if (typeof convert !== 'function') throw new Error('当前酒馆无法转换卡内世界书。');
    const originalCard = await fetchFullCharacterOnDemand(avatar, { fresh: true });
    if (!originalCard || originalCard.avatar !== avatar) throw new Error('无法读取旧角色卡。');
    const boundName = worldNameOf(originalCard);
    const embedded = originalCard.data?.character_book;
    const oldBook = boundName ? await readBoundWorldbook(boundName)
        : embedded ? convert(structuredClone(embedded)) : { entries: {} };
    if (!oldBook?.entries || typeof oldBook.entries !== 'object') {
        throw new Error('无法读取旧卡内嵌世界书。');
    }
    const newEmbedded = incoming.card.data?.character_book;
    if (!newEmbedded) throw new Error('新角色卡没有内嵌世界书。');
    const newBook = convert(structuredClone(newEmbedded));
    if (!newBook?.entries || typeof newBook.entries !== 'object') throw new Error('无法读取新卡内嵌世界书。');
    return {
        avatar, boundName, oldBook, newBook,
        oldBookName: boundName || embedded?.name || '',
        oldBookOrigin: boundName ? '已绑定' : embedded ? '卡内' : '旧卡没有世界书',
        bookName: newEmbedded.name || incoming.card.data.name || '角色世界书',
    };
}

function ensureSameTarget(avatar) {
    const ctx = getHostContext();
    if (currentReplacementAvatar() !== avatar) throw new Error('当前角色发生变化，请重新打开替换窗口。');
    if (ctx?.isSending === true || ctx?.is_send_press === true) throw new Error('请先结束生成，再保存或替换。');
    return ctx;
}

async function writeBook(name, payload) {
    const ctx = getHostContext();
    const world = await ensureWorldInfoModule();
    const save = ctx?.saveWorldInfo || world?.saveWorldInfo;
    if (typeof save !== 'function') throw new Error('当前酒馆缺少世界书保存能力。');
    await save(name, structuredClone(payload), true);
    if (!(await fetchWorldInfoUncached(name))?.entries) throw new Error('无法确认世界书是否保存，请检查书库。');
}

export async function commitReplacementOldBook(source, oldDraft) {
    if (!source.boundName) {
        ensureSameTarget(source.avatar);
        const card = await fetchFullCharacterOnDemand(source.avatar, { fresh: true });
        if (!card || worldNameOf(card)) throw new Error('旧卡绑定已变化，请重新对比。');
        const name = reserveReplacementBookName((card.data?.name || card.name || '旧卡') + '世界书');
        return withWorldbookWriteLock(name, async () => {
            if (getWorldNames().includes(name) || (await fetchWorldInfoUncached(name))?.entries) {
            throw new Error('有同名世界书刚被创建，请重试。');
        }
            await writeBook(name, oldDraft);
            const ctx = getHostContext();
            const world = await ensureWorldInfoModule();
            await (ctx?.updateWorldInfoList || world?.updateWorldInfoList)?.();
            const result = await bindWorldbookToCharacter(source.avatar, name, {
                kind: 'primary', expectedPrimary: '', settings: getSettings(),
            });
            if (!result.ok) throw new Error('草稿已另存为「' + name + '」，绑定失败。' + (result.error || ''));
        });
    }
    return withWorldbookWriteLock(source.boundName, async () => {
        ensureSameTarget(source.avatar);
        const latestCard = await fetchFullCharacterOnDemand(source.avatar, { fresh: true });
        if (worldNameOf(latestCard) !== source.boundName) throw new Error('旧卡绑定已变化，请重新对比。');
        const latest = await readBoundWorldbook(source.boundName);
        if (JSON.stringify(latest) !== JSON.stringify(source.oldBook)) throw new Error('旧书已被修改，请重新对比。');
        await writeBook(source.boundName, oldDraft);
    });
}

function reserveReplacementBookName(base) {
    const root = String(base).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 80) || '角色世界书';
    const used = new Set(getWorldNames());
    let name = root + ' · 替换合并';
    for (let index = 2; used.has(name); index++) name = root + ' · 替换合并 (' + index + ')';
    return name;
}

async function replacementHost(avatar) {
    const ctx = ensureSameTarget(avatar);
    const host = typeof ctx?.getCharacters === 'function'
        ? ctx
        : await import(new URL('/script.js', globalThis.location.href).href);
    if (host.is_send_press === true) throw new Error('请先结束生成，再替换角色。');
    if (typeof ctx?.getRequestHeaders !== 'function' || typeof host.getCharacters !== 'function') {
        throw new Error('当前酒馆无法确认替换及刷新流程。');
    }
    return { ctx, host, chat: contextCard(ctx)?.chat };
}

async function importReplacementFile(ctx, avatar, file, format) {
    ensureSameTarget(avatar);
    const form = new FormData();
    form.append('avatar', file);
    form.append('file_type', format);
    form.append('user_name', ctx.name1 || '');
    form.append('preserved_name', avatar);
    const headers = new Headers(ctx.getRequestHeaders({ omitContentType: true }));
    headers.delete('Content-Type');
    const response = await fetch('/api/characters/import', { method: 'POST', headers, body: form, cache: 'no-cache' });
    const result = await response.json();
    if (!response.ok || result.error || typeof result.file_name !== 'string'
        || result.file_name.replace(/\.png$/i, '') !== avatar.replace(/\.png$/i, '')) {
        throw new Error('酒馆没有确认替换到原角色。');
    }
}

async function refreshReplacement(ctx, host) {
    const world = await ensureWorldInfoModule();
    await (ctx.updateWorldInfoList || world?.updateWorldInfoList)?.();
    await host.getCharacters();
}

export async function commitReplacementImage(avatar, incoming) {
    const { ctx, host, chat } = await replacementHost(avatar);
    await importReplacementFile(ctx, avatar, incoming.file, incoming.format);
    try {
        await refreshReplacement(ctx, host);
        return { chatRestored: await openCharacterChatFile(avatar, chat) };
    } catch {
        return { chatRestored: false };
    }
}

export async function commitReplacementCard(source, incoming, newDraft) {
    const { ctx, host, chat } = await replacementHost(source.avatar);
    const name = reserveReplacementBookName(source.bookName);
    const prepared = prepareReplacementFile(incoming, name);
    return withWorldbookWriteLock(name, async () => {
        if (getWorldNames().includes(name) || (await fetchWorldInfoUncached(name))?.entries) {
            throw new Error('有同名世界书刚被创建，请重试。');
        }
        ensureSameTarget(source.avatar);
        const current = await fetchFullCharacterOnDemand(source.avatar, { fresh: true });
        if (worldNameOf(current) !== source.boundName) throw new Error('旧卡绑定已变化，请重新对比。');
        if (source.boundName && JSON.stringify(await readBoundWorldbook(source.boundName)) !== JSON.stringify(source.oldBook)) {
            throw new Error('旧书已被修改，请重新对比。');
        }
        await writeBook(name, newDraft);
        try {
            await importReplacementFile(ctx, source.avatar, prepared, incoming.format);
            await refreshReplacement(ctx, host);
            const updated = await fetchFullCharacterOnDemand(source.avatar, { fresh: true });
            if (worldNameOf(updated) !== name) throw new Error('已收到替换回执，但无法确认新世界书绑定。');
            const chatRestored = await openCharacterChatFile(source.avatar, chat);
            return { name, chatRestored };
        } catch (err) {
            throw new Error('合并世界书「' + name + '」已保存。' + (err?.message || '替换结果未确认。') + ' 请核对当前角色后再操作。');
        }
    });
}
