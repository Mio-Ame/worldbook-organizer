import {
    bindWorldbookToCharacter, ensureWorldInfoModule, fetchFullCharacterOnDemand, getActiveGlobalWorldSet, getHostContext, getPowerUserSettings, getSettings,
    fetchLatestWorldbookNamesForConflict, getWorldNames, openCharacterChatFile, withWorldbookWriteLock,
    getCharactersInMemory, getCharLoreEntries,
} from './host.js';
import { buildCharacterBindingIndex, buildPersonaBindingIndex, deepClone, findUnscannedShallowCharacters } from './core.js';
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

export function replacementBookBindingState(avatar, boundName, oldBookFromBinding, freshCard = null) {
    if (!oldBookFromBinding || !boundName) {
        return { boundBookCanOverwrite: false, boundBookSharedOwnerCount: 0 };
    }
    const currentAvatar = String(avatar || '').trim();
    const currentBook = String(boundName).trim().toLocaleLowerCase();
    const cachedCharBindings = getSettings()?.cachedCharBindings || {};
    const otherCharacters = getCharactersInMemory().filter(card => String(card?.avatar || '').trim() !== currentAvatar);
    const characters = freshCard ? [...otherCharacters, freshCard] : otherCharacters;
    const index = buildCharacterBindingIndex({
        characters,
        charLore: getCharLoreEntries(),
        cachedCharBindings,
        includeEmbeddedNameMatch: false,
    });
    const ownersByAvatar = new Map();
    for (const [name, owners] of index) {
        if (String(name).trim().toLocaleLowerCase() !== currentBook) continue;
        for (const owner of owners || []) {
            if (owner.source !== 'primary' && owner.source !== 'extra') continue;
            const previous = ownersByAvatar.get(owner.avatar);
            const precedence = { primary: 2, extra: 1 };
            if (!previous || precedence[owner.source] > precedence[previous.source]) ownersByAvatar.set(owner.avatar, owner);
        }
    }
    let boundByPersona = false;
    for (const [name, personas] of buildPersonaBindingIndex(getPowerUserSettings())) {
        if (String(name).trim().toLocaleLowerCase() === currentBook && Array.isArray(personas) && personas.length > 0) {
            boundByPersona = true;
            break;
        }
    }
    let boundByGlobal = false;
    for (const name of getActiveGlobalWorldSet()) {
        if (String(name).trim().toLocaleLowerCase() === currentBook) {
            boundByGlobal = true;
            break;
        }
    }
    const hasUnscannedShallow = findUnscannedShallowCharacters(otherCharacters, cachedCharBindings).length > 0;
    const activePrimary = ownersByAvatar.get(currentAvatar)?.source === 'primary';
    const sharedOwners = [...ownersByAvatar.values()].filter(owner => owner.avatar !== currentAvatar);
    return {
        boundBookCanOverwrite: Boolean(
            activePrimary
            && sharedOwners.length === 0
            && !boundByPersona
            && !boundByGlobal
            && !hasUnscannedShallow
        ),
        boundBookSharedOwnerCount: sharedOwners.length,
    };
}

function sameReplacementSnapshot(left, right) {
    if (Object.is(left, right)) return true;
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
    const leftArray = Array.isArray(left);
    if (leftArray !== Array.isArray(right)) return false;
    if (leftArray) {
        if (left.length !== right.length) return false;
        for (let index = 0; index < left.length; index++) {
            if (!sameReplacementSnapshot(left[index], right[index])) return false;
        }
        return true;
    }
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    for (const key of leftKeys) {
        if (!Object.hasOwn(right, key) || !sameReplacementSnapshot(left[key], right[key])) return false;
    }
    return true;
}

function replacementUidIdentity(value) {
    const raw = String(value ?? '').trim();
    const numeric = Number(raw);
    return raw && Number.isSafeInteger(numeric) && numeric >= 0 ? `n:${numeric}` : `s:${raw}`;
}

function replacementCardSnapshot(card) {
    return {
        spec: card?.spec ?? null,
        spec_version: card?.spec_version ?? null,
        name: card?.name ?? null,
        character_book: card?.character_book ?? null,
        data: card?.data ?? null,
    };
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
        const keptEntries = entries.slice();
        entries.forEach((entry, index) => {
            if (!isSkipped(entry)) return;
            skippedEntries.push({ key: String(index), entry: deepClone(entry) });
            delete keptEntries[index];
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
    const existingUids = new Set();
    for (const [key, entry] of Object.entries(entries)) {
        existingUids.add(replacementUidIdentity(entry?.uid ?? key));
    }
    const skippedUids = new Set();
    for (const { key, entry } of skippedEntries) {
        const uid = String(entry?.uid ?? key);
        const identity = replacementUidIdentity(uid);
        if (existingUids.has(identity) || skippedUids.has(identity)) {
            throw new Error(`隐藏的数据库动态条目 UID ${uid} 与草稿条目冲突，已阻止保存以免丢失动态数据。请撤销冲突迁入后重试。`);
        }
        skippedUids.add(identity);
    }
    if (Array.isArray(entries)) {
        for (const { key, entry } of skippedEntries) {
            const index = Number(key);
            const copy = deepClone(entry);
            if (Number.isSafeInteger(index) && index >= 0 && !Object.hasOwn(entries, String(index))) {
                entries[index] = copy;
            } else {
                if (copy.uid == null) copy.uid = key;
                entries.push(copy);
            }
        }
    } else {
        for (const { key, entry } of skippedEntries) {
            const uid = String(entry?.uid ?? key);
            let targetKey = String(key);
            let suffix = 1;
            while (Object.hasOwn(entries, targetKey)) targetKey = `__preserved_${uid}_${suffix++}`;
            const copy = deepClone(entry);
            if (targetKey !== String(key) && copy.uid == null) copy.uid = key;
            entries[targetKey] = copy;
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
    const bindingState = replacementBookBindingState(avatar, old.boundName, old.oldBookFromBinding, oldCard);
    return {
        avatar, oldCard, ...old, oldBook: split.compareBook, rawOldBook: old.oldBook,
        skippedDatabaseEntries: split.skippedEntries, skippedDatabaseCount: split.skippedDatabaseCount,
        newBook, bookName: newEmbedded.name || incoming.card.data.name || '角色世界书', ...bindingState,
    };
}

export async function inspectReplacementWorldbookOwnership(source, { refreshCharacters = false } = {}) {
    if (!source?.avatar || !source?.boundName || !source.oldBookFromBinding) {
        return { boundBookCanOverwrite: false, boundBookSharedOwnerCount: 0 };
    }
    const { host } = await replacementHost(source.avatar);
    if (refreshCharacters) await host.getCharacters();
    const freshCard = await readOldReplacementCard(source.avatar);
    if (worldNameOf(freshCard) !== source.boundName) throw new Error('旧卡绑定已变化，请重新对比。');
    return replacementBookBindingState(source.avatar, source.boundName, true, freshCard);
}

async function verifyOldReplacementCard(source) {
    ensureSameTarget(source.avatar);
    const card = await readOldReplacementCard(source.avatar);
    if (worldNameOf(card) !== source.boundName) throw new Error('旧卡绑定已变化，请重新对比。');
    if (!source.oldCard?.data || !sameReplacementSnapshot(replacementCardSnapshot(card), replacementCardSnapshot(source.oldCard))) {
        throw new Error('旧角色卡设定、开场白或脚本已变化，请重新对比后再保存，避免覆盖新修改。');
    }
    return card;
}

async function verifyOldReplacementSource(source) {
    const card = await verifyOldReplacementCard(source);
    const current = await readOldReplacementBook(card, await replacementBookConverter());
    const expectedOldBook = source.rawOldBook ?? source.oldBook;
    if (current.oldBookFromBinding !== source.oldBookFromBinding || !sameReplacementSnapshot(current.oldBook, expectedOldBook)) {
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
        let lockName = reserveReplacementBookName(base);
        for (let attempt = 0; attempt < 12; attempt++) {
            const outcome = await withWorldbookWriteLock(lockName, async () => {
                const latestNames = await fetchLatestWorldbookNamesForConflict();
                const name = reserveReplacementBookName(base, latestNames);
                if (name !== lockName) return { retryWith: name };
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
                return { result: { name, rawBook: deepClone(draftToWrite) } };
            });
            if (outcome?.result) return outcome.result;
            if (!outcome?.retryWith) throw new Error('世界书名称刚发生变化，请重新对比后重试。');
            lockName = outcome.retryWith;
        }
        throw new Error('世界书名称持续发生变化，请重新对比后重试。');
    }
    return withWorldbookWriteLock(source.boundName, async () => {
        await verifyOldReplacementSource(source);
        await writeBook(source.boundName, draftToWrite);
        return { name: source.boundName, rawBook: deepClone(draftToWrite) };
    });
}

function cleanReplacementBookName(base) {
    return String(base).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 80) || '角色世界书';
}

function reserveIncomingReplacementBookName(base, names = getWorldNames()) {
    const root = cleanReplacementBookName(base)
        .replace(/\s*·\s*替换合并(?:\s+\(\d+\))?\s*$/i, '')
        .trim() || '角色世界书';
    const knownNames = Array.isArray(names) ? names : getWorldNames();
    const usedLower = new Set(knownNames.map((name) => String(name ?? '').trim().toLocaleLowerCase()).filter(Boolean));
    if (!usedLower.has(root.toLocaleLowerCase())) return root;
    for (let index = 2; ; index += 1) {
        const candidate = `${root} (${index})`;
        if (!usedLower.has(candidate.toLocaleLowerCase())) return candidate;
    }
}

function reserveReplacementBookName(base, names = getWorldNames()) {
    const root = cleanReplacementBookName(base);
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

export async function commitReplacementCard(source, incoming, newDraft, {
    card = incoming.card, keepAvatar = false, overwriteBoundBook = false,
} = {}) {
    const { ctx, host, chat } = await replacementHost(source.avatar);
    if (overwriteBoundBook && (!source.oldBookFromBinding || !source.boundName)) {
        throw new Error('旧角色没有可安全覆盖的绑定世界书，请另存为新世界书。');
    }
    const name = overwriteBoundBook ? source.boundName : reserveIncomingReplacementBookName(source.bookName);
    const avatarPreview = keepAvatar ? await readOriginalReplacementAvatar(source.avatar) : null;
    const prepared = prepareReplacementFile(incoming, name, { card, avatarPreview });
    const replacementInput = { ...incoming, file: prepared, format: keepAvatar ? 'png' : incoming.format };
    return withWorldbookWriteLock(name, async () => {
        let writeAttempted = false;
        let wroteBook = false;
        let importAttempted = false;
        let importSucceeded = false;
        try {
            await host.getCharacters();
            const oldCard = await verifyOldReplacementSource(source);
            if (overwriteBoundBook) {
                const ownership = replacementBookBindingState(source.avatar, source.boundName, true, oldCard);
                if (!ownership.boundBookCanOverwrite) {
                    const count = ownership.boundBookSharedOwnerCount;
                    throw new Error(count
                        ? `旧世界书还被其他 ${count} 个角色使用，本次不能原位覆盖，请另存为新世界书。`
                        : '无法确认旧世界书由当前角色独占，本次不能原位覆盖，请另存为新世界书。');
                }
            } else {
                const latestNames = await fetchLatestWorldbookNamesForConflict();
                const latestName = reserveIncomingReplacementBookName(source.bookName, latestNames);
                if (latestName !== name) throw new Error('世界书目录刚发生变化，请重新确认另存名称后重试。');
                await ensureNewReplacementBook(name);
            }
            writeAttempted = true;
            const draftToWrite = overwriteBoundBook
                ? preserveSkippedReplacementEntries(newDraft, source.skippedDatabaseEntries)
                : newDraft;
            await writeBook(name, draftToWrite);
            wroteBook = true;
            if (overwriteBoundBook) await verifyOldReplacementCard(source);
            else await verifyOldReplacementSource(source);
            importAttempted = true;
            const importResult = await importReplacementFile(ctx, source.avatar, prepared, replacementInput.format);
            importSucceeded = true;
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
            let rolledBack = false;
            let rollbackState = '';
            if (wroteBook && overwriteBoundBook && source?.rawOldBook && !importSucceeded) {
                try {
                    await writeBook(name, source.rawOldBook);
                    rolledBack = true;
                    rollbackState = `已自动恢复原世界书「${name}」。`;
                } catch (rollbackErr) {
                    rollbackState = `合并世界书「${name}」已保存，但自动回滚失败，请手动核对（${rollbackErr?.message || rollbackErr}）。`;
                }
            }
            const state = importSucceeded
                ? `新角色卡与合并世界书「${name}」已写入成功，但后续刷新或恢复聊天失败，请手动刷新角色列表或聊天记录：`
                : (rollbackState || (wroteBook
                    ? importAttempted ? `合并世界书「${name}」已保存。` : `合并世界书「${name}」已保存，但角色导入尚未开始。`
                    : writeAttempted ? `世界书「${name}」写入已发起但未能确认，角色导入尚未开始。` : ''));
            const wrapped = new Error(state + (err?.message || '替换结果未确认。') + ' 请核对当前角色和世界书后再操作。');
            wrapped.writeAttempted = writeAttempted;
            wrapped.wroteBook = wroteBook;
            wrapped.importAttempted = importAttempted;
            wrapped.importSucceeded = importSucceeded;
            wrapped.lorebookFailed = Boolean(err?.lorebookFailed);
            wrapped.rolledBack = rolledBack;
            throw wrapped;
        }
    });
}
