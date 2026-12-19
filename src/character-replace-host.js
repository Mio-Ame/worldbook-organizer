import {
    bindWorldbookToCharacter, ensureWorldInfoModule, fetchFullCharacterOnDemand, getHostContext, getSettings,
    fetchLatestWorldbookNamesForConflict, getWorldNames, openCharacterChatFile, withWorldbookWriteLock,
} from './host.js';
import { deepClone } from './core.js';
import { prepareReplacementFile, readReplacementCard } from './character-replace-card.js';
import { isReplacementDatabaseProjection } from './database-entry-detect.js';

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

function hasUsableEmbeddedEntries(book) {
    const entries = book?.entries;
    return Array.isArray(entries)
        || Boolean(entries && typeof entries === 'object' && Object.keys(entries).length > 0);
}

async function requestReplacementJson(path, body = {}) {
    try {
        const headers = getHostContext()?.getRequestHeaders?.() ?? { 'Content-Type': 'application/json' };
        const response = await fetch(path, { method: 'POST', headers, body: JSON.stringify(body) });
        return { status: response.status, payload: response.ok ? await response.json() : null };
    } catch {
        return { status: 0, payload: null };
    }
}

async function readReplacementBook(name) {
    const { status, payload } = await requestReplacementJson('/api/worldinfo/get', { name });
    const hasEntries = payload?.entries && typeof payload.entries === 'object';
    if (hasEntries && Object.keys(payload.entries).length) return { state: 'loaded', payload };
    if (!hasEntries && status !== 404) return { state: 'unreadable' };

    // WHY: Missing books and valid empty books both return { entries: {} } in ST and TT.
    const { payload: catalog } = await requestReplacementJson('/api/worldinfo/list');
    const names = Array.isArray(catalog) && catalog.every(book => typeof book?.file_id === 'string')
        ? catalog.map(book => book.file_id)
        : (await requestReplacementJson('/api/settings/get')).payload?.world_names;
    if (!Array.isArray(names)) return { state: 'unreadable' };
    const targetLower = String(name ?? '').trim().toLowerCase();
    if (!names.some((n) => String(n ?? '').trim().toLowerCase() === targetLower)) return { state: 'missing' };
    return hasEntries ? { state: 'loaded', payload } : { state: 'unreadable' };
}

async function readOldReplacementBook(card, convert) {
    const boundName = worldNameOf(card);
    const embedded = card.data?.character_book;
    if (boundName) {
        const result = await readReplacementBook(boundName);
        if (result.state === 'loaded') {
            return { boundName, oldBook: result.payload, oldBookName: boundName, oldBookOrigin: '已绑定', oldBookFromBinding: true };
        }
        if (result.state !== 'missing' || !hasUsableEmbeddedEntries(embedded)) {
            const reason = result.state === 'missing' ? ' 找不到该绑定，旧卡也没有可用的内嵌备份。' : '';
            throw new Error(`无法读取旧卡绑定的世界书「${boundName}」。${reason}`);
        }
    }
    const oldBook = embedded ? convert(deepClone(embedded)) : { entries: {} };
    if (!oldBook?.entries || typeof oldBook.entries !== 'object') throw new Error('无法读取旧卡内嵌世界书。');
    return {
        boundName, oldBook, oldBookFromBinding: false, oldBookName: embedded?.name || '',
        oldBookOrigin: boundName ? '卡内备份（原绑定失效）' : embedded ? '卡内' : '旧卡没有世界书',
    };
}

async function readOldReplacementCard(avatar) {
    const card = await fetchFullCharacterOnDemand(avatar, { fresh: true });
    if (card?.avatar !== avatar) throw new Error('无法读取旧角色卡。');
    return card;
}

function splitReplacementOldBook(oldBook) {
    const entries = oldBook?.entries;
    if (!entries || typeof entries !== 'object') {
        return { compareBook: oldBook, skippedEntries: [], skippedDatabaseCount: 0 };
    }
    const skippedEntries = [];
    const isSkipped = (entry) => Boolean(entry) && typeof entry === 'object' && isReplacementDatabaseProjection(entry);
    if (Array.isArray(entries)) {
        const keptEntries = entries.filter((entry, index) => {
            if (!isSkipped(entry)) return true;
            skippedEntries.push({ key: String(entry.uid ?? index), entry: deepClone(entry) });
            return false;
        });
        return {
            compareBook: { ...oldBook, entries: keptEntries },
            skippedEntries,
            skippedDatabaseCount: skippedEntries.length,
        };
    }
    const keptEntries = {};
    for (const [key, entry] of Object.entries(entries)) {
        if (isSkipped(entry)) {
            skippedEntries.push({ key, entry: deepClone(entry) });
            continue;
        }
        keptEntries[key] = entry;
    }
    return {
        compareBook: { ...oldBook, entries: keptEntries },
        skippedEntries,
        skippedDatabaseCount: skippedEntries.length,
    };
}

function preserveSkippedReplacementEntries(oldDraft, skippedEntries) {
    if (!Array.isArray(skippedEntries) || skippedEntries.length === 0) return oldDraft;
    const draft = deepClone(oldDraft && typeof oldDraft === 'object' ? oldDraft : { entries: {} });
    const entries = draft.entries && typeof draft.entries === 'object' ? draft.entries : {};
    const existingUids = new Set(Object.entries(entries).map(([key, entry]) => String(entry?.uid ?? key)));
    if (Array.isArray(entries)) {
        for (const { key, entry } of skippedEntries) {
            const uid = String(entry?.uid ?? key);
            if (existingUids.has(uid)) continue;
            entries.push(deepClone(entry));
            existingUids.add(uid);
        }
    } else {
        for (const { key, entry } of skippedEntries) {
            const uid = String(entry?.uid ?? key);
            if (existingUids.has(uid)) continue;
            let targetKey = key;
            let suffix = 1;
            while (Object.hasOwn(entries, targetKey)) targetKey = `__preserved_${uid}_${suffix++}`;
            entries[targetKey] = deepClone(entry);
            existingUids.add(uid);
        }
    }
    draft.entries = entries;
    return draft;
}

async function replacementBookConverter() {
    const ctx = getHostContext();
    const world = await ensureWorldInfoModule();
    const convert = ctx?.convertCharacterBook || world?.convertCharacterBook;
    if (typeof convert !== 'function') throw new Error('当前酒馆无法转换卡内世界书。');
    return convert;
}

export async function readReplacementWorldbook(avatar, incoming) {
    const convert = await replacementBookConverter();
    const oldCard = await readOldReplacementCard(avatar);
    const old = await readOldReplacementBook(oldCard, convert);
    const newEmbedded = incoming.card.data?.character_book;
    if (!newEmbedded) throw new Error('新角色卡没有内嵌世界书。');
    const newBook = convert(deepClone(newEmbedded));
    if (!newBook?.entries || typeof newBook.entries !== 'object') throw new Error('无法读取新卡内嵌世界书。');
    const split = splitReplacementOldBook(old.oldBook);
    return {
        avatar, oldCard, ...old, oldBook: split.compareBook, rawOldBook: old.oldBook,
        skippedDatabaseEntries: split.skippedEntries, skippedDatabaseCount: split.skippedDatabaseCount,
        newBook, bookName: newEmbedded.name || incoming.card.data.name || '角色世界书',
    };
}

async function verifyOldReplacementSource(source) {
    ensureSameTarget(source.avatar);
    const card = await readOldReplacementCard(source.avatar);
    if (worldNameOf(card) !== source.boundName) throw new Error('旧卡绑定已变化，请重新对比。');
    const current = await readOldReplacementBook(card, await replacementBookConverter());
    const expectedOldBook = source.rawOldBook ?? source.oldBook;
    if (current.oldBookFromBinding !== source.oldBookFromBinding || JSON.stringify(current.oldBook) !== JSON.stringify(expectedOldBook)) {
        throw new Error('旧书已变化，请重新对比。');
    }
    return card;
}

async function ensureNewReplacementBook(name) {
    const result = await readReplacementBook(name);
    if (result.state === 'loaded') throw new Error('有同名世界书刚被创建，请重试。');
    if (result.state !== 'missing') throw new Error('无法确认新世界书文件名是否可用。');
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
    await save(name, deepClone(payload), true);
    if ((await readReplacementBook(name)).state !== 'loaded') throw new Error('无法确认世界书是否保存，请检查书库。');
}

export async function commitReplacementOldBook(source, oldDraft) {
    const draftToWrite = preserveSkippedReplacementEntries(oldDraft, source.skippedDatabaseEntries);
    if (!source.oldBookFromBinding) {
        const card = await readOldReplacementCard(source.avatar);
        const base = (card.data?.name || card.name || '旧卡') + '世界书';
        const lockName = reserveReplacementBookName(base);
        return withWorldbookWriteLock(lockName, async () => {
            const latestNames = await fetchLatestWorldbookNamesForConflict();
            const name = reserveReplacementBookName(base, latestNames);
            await ensureNewReplacementBook(name);
            await verifyOldReplacementSource(source);
            await writeBook(name, draftToWrite);
            const ctx = getHostContext();
            const world = await ensureWorldInfoModule();
            await (ctx?.updateWorldInfoList || world?.updateWorldInfoList)?.();
            const result = await bindWorldbookToCharacter(source.avatar, name, {
                kind: 'primary', expectedPrimary: source.boundName, settings: getSettings(),
            });
            if (!result.ok) throw new Error('草稿已另存为「' + name + '」，绑定失败。' + (result.error || ''));
            return { name };
        });
    }
    return withWorldbookWriteLock(source.boundName, async () => {
        await verifyOldReplacementSource(source);
        await writeBook(source.boundName, draftToWrite);
        return { name: source.boundName };
    });
}

function reserveReplacementBookName(base, names = getWorldNames()) {
    const root = String(base).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 80) || '角色世界书';
    const knownNames = Array.isArray(names) ? names : getWorldNames();
    const usedLower = new Set(knownNames.map((n) => String(n ?? '').trim().toLowerCase()).filter(Boolean));
    let name = root + ' · 替换合并';
    for (let index = 2; usedLower.has(name.toLowerCase()); index++) name = root + ' · 替换合并 (' + index + ')';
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
    const rawText = await response.text();
    let result;
    try {
        result = JSON.parse(rawText);
    } catch {
        const snippet = String(rawText ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
        throw new Error(`酒馆没有确认替换到原角色（HTTP ${response.status}）。` + (snippet ? `响应片段：${snippet}` : ''));
    }
    const returnedAvatar = typeof result?.file_name === 'string' ? result.file_name
        : typeof result?.avatar === 'string' ? result.avatar
            : typeof result?.avatar_url === 'string' ? result.avatar_url : '';
    const returnedName = returnedAvatar.split(/[\\/]/).at(-1) || '';
    if (!response.ok || result?.error || !returnedName
        || returnedName.replace(/\.png$/i, '') !== avatar.replace(/\.png$/i, '')) {
        throw new Error('酒馆没有确认替换到原角色。');
    }
    if (result?.replaced === false) throw new Error('角色卡已作为普通导入处理，未确认原角色替换。');
    if (result?.lorebook?.status === 'failed') {
        const error = new Error('角色卡已写入，但新世界书未能接管。请手动核对当前角色绑定；不会自动重试。');
        error.lorebookFailed = true;
        throw error;
    }
    return result;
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

async function readOriginalReplacementAvatar(avatar) {
    const response = await fetch(`/characters/${encodeURIComponent(avatar)}`, { cache: 'no-cache' });
    if (!response.ok) throw new Error('无法读取旧角色头像文件，请取消保留旧头像后重试。');
    const blob = await response.blob();
    if (blob.size > 32 * 1024 * 1024) throw new Error('旧角色头像文件过大，无法安全保留。');
    const file = new File([blob], avatar, { type: blob.type || 'image/png' });
    const preview = await readReplacementCard(file);
    if (preview.format !== 'png') throw new Error('旧角色头像文件不是可保留的 PNG。');
    return preview;
}

export async function commitReplacementCard(source, incoming, newDraft, { card = incoming.card, keepAvatar = false } = {}) {
    const { ctx, host, chat } = await replacementHost(source.avatar);
    const name = reserveReplacementBookName(source.bookName);
    const avatarPreview = keepAvatar ? await readOriginalReplacementAvatar(source.avatar) : null;
    const prepared = prepareReplacementFile(incoming, name, { card, avatarPreview });
    const replacementInput = { ...incoming, file: prepared, format: keepAvatar ? 'png' : incoming.format };
    return withWorldbookWriteLock(name, async () => {
        let wroteBook = false;
        let importAttempted = false;
        await ensureNewReplacementBook(name);
        await verifyOldReplacementSource(source);
        await writeBook(name, newDraft);
        wroteBook = true;
        try {
            importAttempted = true;
            const importResult = await importReplacementFile(ctx, source.avatar, prepared, replacementInput.format);
            if (importResult?.replaced === true) {
                const afterImport = await fetchFullCharacterOnDemand(source.avatar, { fresh: true });
                const currentName = worldNameOf(afterImport);
                if (currentName !== name) {
                    if (currentName !== source.boundName) throw new Error('替换后的角色绑定已变化，未覆盖当前世界书绑定。请手动核对。');
                    const world = await ensureWorldInfoModule();
                    await (ctx.updateWorldInfoList || world?.updateWorldInfoList)?.();
                    const binding = await bindWorldbookToCharacter(source.avatar, name, {
                        kind: 'primary', expectedPrimary: source.boundName, settings: getSettings(),
                    });
                    if (!binding.ok) throw new Error('角色卡已替换，但新世界书绑定失败：' + (binding.error || '请手动核对当前绑定。'));
                }
            }
            await refreshReplacement(ctx, host);
            const updated = await fetchFullCharacterOnDemand(source.avatar, { fresh: true });
            if (worldNameOf(updated) !== name) throw new Error('已收到替换回执，但无法确认新世界书绑定。');
            const chatRestored = await openCharacterChatFile(source.avatar, chat);
            return { name, chatRestored };
        } catch (err) {
            const wrapped = new Error(err?.lorebookFailed
                ? '合并世界书「' + name + '」已保存。' + err.message
                : '合并世界书「' + name + '」已保存。' + (err?.message || '替换结果未确认。') + ' 请核对当前角色后再操作。');
            wrapped.wroteBook = wroteBook;
            wrapped.importAttempted = importAttempted;
            wrapped.lorebookFailed = Boolean(err?.lorebookFailed);
            throw wrapped;
        }
    });
}
