import { mountScanScopePicker } from './scan-scope-picker.js';
import { readScanScope, resolveLiveScanScope } from './core/scan-scope.js';
import { getSettings } from './host.js';
import { createPagedList } from './chunked-dom-sync.js';
/**
 * Lazily loaded maintenance dialog for database residue cleanup.
 * This module is imported only after the user clicks the maintenance button in
 * Settings → 兼容与脚本. Keep all scanning sequential and release raw payloads immediately.
 */

import { _callbacks, closeSubModal, createSubModal, esc } from './panel-window.js';
import { createEntryPreviewController, renderEntryPreviewCardHtml } from './entry-preview-card.js';
import {
    copyTextToClipboard, bindWorldbookToCharacter, ensureWorldInfoModule, fetchWorldbookDirectoryNames, fetchWorldInfoUncached,
    deleteWorldbooksFromHost, getCharLoreEntries, getCharactersInMemory, getCurrentCharacterAvatar, getHostContext,
    getWorldNames, saveSettings, showToast, unbindExtraWorldbookFromChar, withWorldbookWriteLock,
} from './host.js';
import { addCustomGroup, charaFileName, deepClone, resolveUniqueWorldbookName } from './core.js';
import { isLowMemMobile } from './core/env.js';
import {
    classifyDatabaseCleanupEntry, classifyDatabaseEntry, hasAgentWorldbookMeta, isDedicatedDatabaseWorldbookPayload,
    stripAgentWorldbookMeta,
} from './database-entry-detect.js';

const RUNTIME_HINT = '数据库插件当前处于启用状态，清理后下次同步可能会重新生成当前对话的条目。';
let databaseMemoryCreationInFlight = false;

function cleanupEntryTitle(entry) {
    return String(entry?.rawComment ?? entry?.comment ?? entry?.title ?? '').trim() || '未命名条目';
}

function entryValues(entries) {
    if (Array.isArray(entries)) return entries.map((entry, index) => [String(index), entry]);
    if (!entries || typeof entries !== 'object') return [];
    return Object.entries(entries);
}

/** Build a compact, content-free preview of one worldbook's cleanup candidates. */
export function scanDatabaseCleanupEntries(entries) {
    const defaultEntries = [];
    const importedEntries = [];
    const metaEntries = [];
    for (const [key, entry] of entryValues(entries)) {
        if (!entry || typeof entry !== 'object') continue;
        const uid = String(entry.uid ?? key);
        const title = cleanupEntryTitle(entry);
        if (hasAgentWorldbookMeta(entry)) metaEntries.push({ uid, title });
        const cleanupKind = classifyDatabaseCleanupEntry(entry);
        if (cleanupKind === 'default') {
            defaultEntries.push({ uid, title, category: classifyDatabaseEntry(entry) || 'database' });
        } else if (cleanupKind === 'imported') {
            importedEntries.push({ uid, title, category: 'imported' });
        }
    }
    return {
        defaultEntries, importedEntries, metaEntries,
        total: defaultEntries.length + importedEntries.length,
    };
}

export function scanDatabaseCleanupPayload(payload) {
    return scanDatabaseCleanupEntries(payload?.entries);
}

/**
 * Scan every worldbook sequentially, retaining only hit metadata (never raw content).
 * Each raw payload is dropped before moving to the next book; aborting stops immediately.
 */
export async function scanDatabaseCleanupWorldbooks({
    worldNames = getWorldNames(),
    readBook = (name, options) => fetchWorldInfoUncached(name, { ...options, bypassInFlight: true }),
    signal,
    onProgress,
    yieldMs = isLowMemMobile() ? 12 : 0,
} = {}) {
    const names = Array.isArray(worldNames) ? [...new Set(worldNames.map((name) => String(name ?? '').trim()).filter(Boolean))] : [];
    const results = [];
    const failed = [];
    let done = 0;
    for (const name of names) {
        if (signal?.aborted) break;
        if (typeof onProgress === 'function') {
            try { onProgress({ done, total: names.length, currentName: name }); } catch { /* UI progress must not stop cleanup. */ }
        }
        let payload = null;
        try {
            payload = await readBook(name, { signal });
            if (signal?.aborted) break;
            if (payload && typeof payload === 'object') {
                const hit = scanDatabaseCleanupPayload(payload);
                if (hit.total > 0 || hit.metaEntries.length > 0) results.push({ name, ...hit });
            }
        } catch (err) {
            if (!signal?.aborted) failed.push({ name, error: String(err?.message || err) });
        } finally {
            payload = null;
        }
        done += 1;
        if (typeof onProgress === 'function') {
            try { onProgress({ done, total: names.length, currentName: name }); } catch { /* ignore */ }
        }
        if (!signal?.aborted && yieldMs > 0 && done % 8 === 0) {
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
    }
    return { results, failed, done, total: names.length, cancelled: Boolean(signal?.aborted) };
}

function removeUidFromEntries(entries, removedUids) {
    if (Array.isArray(entries)) {
        return entries.filter((entry, index) => !entry || typeof entry !== 'object' || !removedUids.has(String(entry.uid ?? index)));
    }
    for (const [key, entry] of Object.entries(entries)) {
        if (!entry || typeof entry !== 'object') continue;
        if (removedUids.has(String(entry.uid ?? key))) delete entries[key];
    }
    return entries;
}

function stripMetaFromEntries(entries) {
    for (const [, entry] of entryValues(entries)) {
        if (!entry || typeof entry !== 'object') continue;
        for (const field of ['comment', 'rawComment']) {
            if (typeof entry[field] !== 'string') continue;
            const stripped = stripAgentWorldbookMeta(entry[field]);
            if (stripped !== entry[field]) entry[field] = stripped;
        }
    }
}

/**
 * Apply selected cleanup operations to a cloned worldbook payload. Original objects stay untouched.
 * Imported entries are only removed when cleanupImported is explicitly true; Agent metadata
 * entries are never deleted. Metadata stripping only edits comment text of remaining entries.
 */
export function cleanDatabaseCleanupPayload(payload, {
    cleanupDefault = true, cleanupImported = false, stripAgentMeta = false,
} = {}) {
    if (!payload || typeof payload !== 'object' || !payload.entries || typeof payload.entries !== 'object') {
        return { ok: false, error: '世界书数据无效，未执行清理。', deletedCount: 0, strippedCount: 0, changedCount: 0, payload: null };
    }
    const next = deepClone(payload);
    const removedUids = new Set();
    let deletedCount = 0;
    let strippedCount = 0;
    if (Array.isArray(next.entries)) {
        next.entries = next.entries.filter((entry, index) => {
            if (!entry || typeof entry !== 'object') return true;
            const kind = classifyDatabaseCleanupEntry(entry);
            if ((kind === 'default' && cleanupDefault) || (kind === 'imported' && cleanupImported)) {
                removedUids.add(String(entry.uid ?? index));
                deletedCount += 1;
                return false;
            }
            return true;
        });
    } else {
        for (const [key, entry] of Object.entries(next.entries)) {
            if (!entry || typeof entry !== 'object') continue;
            const kind = classifyDatabaseCleanupEntry(entry);
            if ((kind === 'default' && cleanupDefault) || (kind === 'imported' && cleanupImported)) {
                removedUids.add(String(entry.uid ?? key));
                delete next.entries[key];
                deletedCount += 1;
            }
        }
    }
    if (stripAgentMeta && next.entries) {
        for (const [, entry] of entryValues(next.entries)) {
            if (!entry || typeof entry !== 'object') continue;
            let strippedAny = false;
            for (const field of ['comment', 'rawComment']) {
                if (typeof entry[field] !== 'string') continue;
                const stripped = stripAgentWorldbookMeta(entry[field]);
                if (stripped !== entry[field]) {
                    entry[field] = stripped;
                    strippedAny = true;
                }
            }
            if (strippedAny) strippedCount += 1;
        }
    }
    const originalEntries = next.originalData?.entries;
    if (originalEntries && typeof originalEntries === 'object') {
        next.originalData.entries = removeUidFromEntries(originalEntries, removedUids);
        if (stripAgentMeta) stripMetaFromEntries(next.originalData.entries);
    }
    return {
        ok: true, payload: next, deletedCount, strippedCount,
        changedCount: deletedCount + strippedCount,
        removedUids: [...removedUids],
    };
}

async function saveWorldbookPayload(bookName, payload) {
    const ctx = getHostContext();
    let world = null;
    if (typeof ctx?.saveWorldInfo !== 'function' || typeof ctx?.updateWorldInfoList !== 'function') {
        try { world = await ensureWorldInfoModule(); } catch { /* fall back to /api/worldinfo/edit below */ }
    }
    const saveFn = ctx?.saveWorldInfo || world?.saveWorldInfo;
    if (typeof saveFn === 'function') {
        await saveFn(bookName, deepClone(payload), true);
    } else {
        const headers = ctx?.getRequestHeaders?.() || { 'Content-Type': 'application/json' };
        const res = await fetch('/api/worldinfo/edit', {
            method: 'POST', headers, body: JSON.stringify({ name: bookName, data: payload }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
    }
    const updateListFn = ctx?.updateWorldInfoList || world?.updateWorldInfoList;
    if (typeof updateListFn === 'function') await updateListFn();
}

/**
 * Safely clean one book: re-read under the shared per-book lock, apply only selected
 * operations, write back, then refresh the worldbook list.
 */
export async function cleanDatabaseWorldbook(bookName, {
    cleanupDefault = true, cleanupImported = false, stripAgentMeta = false,
} = {}) {
    const clean = String(bookName ?? '').trim();
    if (!clean) return { ok: false, deletedCount: 0, strippedCount: 0, changedCount: 0, error: '世界书名为空。' };
    return withWorldbookWriteLock(clean, async () => {
        const payload = await fetchWorldInfoUncached(clean, { bypassInFlight: true });
        if (!payload || typeof payload !== 'object' || !payload.entries) {
            return { ok: false, deletedCount: 0, strippedCount: 0, changedCount: 0, error: `无法读取世界书「${clean}」。` };
        }
        const result = cleanDatabaseCleanupPayload(payload, { cleanupDefault, cleanupImported, stripAgentMeta });
        if (!result.ok) return { ...result, payload: null };
        if (result.changedCount === 0) {
            return { ok: true, deletedCount: 0, strippedCount: 0, changedCount: 0 };
        }
        try {
            await saveWorldbookPayload(clean, result.payload);
        } catch (err) {
            return {
                ok: false, deletedCount: 0, strippedCount: 0, changedCount: 0,
                error: `保存世界书「${clean}」失败：${err?.message || err}`,
            };
        }
        return {
            ok: true, deletedCount: result.deletedCount, strippedCount: result.strippedCount,
            changedCount: result.changedCount,
        };
    });
}

/** Run a batch of per-book cleanup jobs; each book uses its own shared write lock. */
export async function cleanDatabaseWorldbooks(bookSelections, { signal, onProgress } = {}) {
    const selections = Array.isArray(bookSelections) ? bookSelections.filter((item) => item && String(item.name ?? '').trim()) : [];
    const results = [];
    const failedBooks = [];
    let cleanedBooks = 0;
    let cleanedEntries = 0;
    for (const selection of selections) {
        if (signal?.aborted) break;
        if (typeof onProgress === 'function') {
            try { onProgress({ name: selection.name, cleanedBooks, cleanedEntries }); } catch { /* ignore */ }
        }
        const result = await cleanDatabaseWorldbook(selection.name, selection);
        results.push({ name: selection.name, ...result });
        if (result.ok && result.changedCount > 0) {
            cleanedBooks += 1;
            cleanedEntries += result.changedCount;
        } else if (!result.ok) {
            failedBooks.push({ name: selection.name, error: result.error });
        }
    }
    return {
        results, cleanedBooks, cleanedEntries, failedBooks,
        cancelled: Boolean(signal?.aborted),
    };
}

const sameWorldbookName = (left, right) => String(left ?? '').trim().toLowerCase() === String(right ?? '').trim().toLowerCase();

/**
 * Save a cleaned copy of one worldbook under a fresh name. The source book is read but
 * never written; collision checks are repeated inside the target name's write lock.
 */
export async function saveDatabasePureCopy(bookName, {
    cleanupDefault = true, cleanupImported = false, stripAgentMeta = false, extraReservedNames = [],
} = {}) {
    const sourceName = String(bookName ?? '').trim();
    if (!sourceName) return { ok: false, error: '世界书名为空。' };
    const payload = await fetchWorldInfoUncached(sourceName, { bypassInFlight: true });
    if (!payload || typeof payload !== 'object' || !payload.entries) {
        return { ok: false, error: `无法读取世界书「${sourceName}」。` };
    }
    const cleaned = cleanDatabaseCleanupPayload(payload, { cleanupDefault, cleanupImported, stripAgentMeta });
    if (!cleaned.ok) return { ok: false, error: cleaned.error || '世界书数据无效，未另存副本。' };
    const baseName = `${sourceName}（纯净设定）`;
    const reserved = new Set(Array.isArray(extraReservedNames) ? extraReservedNames : []);
    const reservedDirectoryNames = new Set();
    for (let attempt = 0; attempt < 8; attempt += 1) {
        const knownNames = [...getWorldNames(), ...reserved, ...reservedDirectoryNames];
        const targetName = resolveUniqueWorldbookName(baseName, knownNames);
        if (!targetName) return { ok: false, error: '无法生成纯净副本名称。' };
        const outcome = await withWorldbookWriteLock(targetName, async () => {
            const insideNames = await fetchWorldbookDirectoryNames();
            if (!Array.isArray(insideNames)) {
                return { ok: false, error: '无法核对最新世界书目录，已阻止另存纯净副本。' };
            }
            if ([...insideNames, ...reserved].some((name) => sameWorldbookName(name, targetName))) {
                return { collision: true, directoryNames: insideNames };
            }
            try {
                await saveWorldbookPayload(targetName, cleaned.payload);
            } catch (err) {
                return { ok: false, error: `另存纯净副本「${targetName}」失败：${err?.message || err}` };
            }
            const entries = cleaned.payload.entries;
            const entryCount = Array.isArray(entries) ? entries.length : Object.keys(entries).length;
            return {
                ok: true, name: targetName, entryCount,
                removedCount: cleaned.deletedCount, strippedCount: cleaned.strippedCount,
            };
        });
        if (outcome.collision) {
            for (const name of outcome.directoryNames || []) reservedDirectoryNames.add(name);
            continue;
        }
        return outcome;
    }
    return { ok: false, error: `无法为「${sourceName}」生成不重名的纯净副本名称。` };
}

/** Save pure copies sequentially for selected books; never modifies the original books. */
export async function saveDatabasePureCopies(bookSelections, { signal, onProgress } = {}) {
    const selections = (Array.isArray(bookSelections) ? bookSelections : [])
        .filter((item) => item && item.selected !== false && String(item.name ?? '').trim());
    const results = [];
    const failedBooks = [];
    const savedNames = [];
    let savedBooks = 0;
    let savedEntries = 0;
    for (const selection of selections) {
        if (signal?.aborted) break;
        if (typeof onProgress === 'function') {
            try { onProgress({ name: selection.name, savedBooks, savedEntries }); } catch { /* ignore */ }
        }
        const result = await saveDatabasePureCopy(selection.name, { ...selection, extraReservedNames: savedNames });
        results.push({ name: selection.name, ...result });
        if (result.ok) {
            savedBooks += 1;
            savedEntries += Number(result.entryCount) || 0;
            savedNames.push(result.name);
        } else {
            failedBooks.push({ name: selection.name, error: result.error });
        }
    }
    return { results, savedBooks, savedEntries, savedNames, failedBooks, cancelled: Boolean(signal?.aborted) };
}

const DATABASE_GROUP_NAME = '数据库';

/** Find the custom 「数据库」 group or create it through the normal WBO group structure. */
export function ensureDatabaseGroup(settings) {
    if (!settings || typeof settings !== 'object') return null;
    if (!Array.isArray(settings.groups)) settings.groups = [];
    const existing = settings.groups.find((group) => group && String(group.name ?? '').trim() === DATABASE_GROUP_NAME);
    if (existing) return { group: existing, created: false };
    const group = addCustomGroup(settings, { name: DATABASE_GROUP_NAME });
    return group ? { group, created: true } : null;
}

/** Assign one book to the WBO 「数据库」 group, mirroring assignBookToGroup's custom-target override rule. */
export function assignBookToDatabaseGroup(settings, bookName, { isCharBound = false, overwrite = false } = {}) {
    const name = String(bookName ?? '').trim();
    if (!settings || typeof settings !== 'object' || !name) return { ok: false, error: '世界书名无效。' };
    settings.assignments ||= {};
    if (!overwrite && settings.assignments[name]) {
        return { ok: false, skipped: true, reason: 'assigned', name };
    }
    const ensured = ensureDatabaseGroup(settings);
    if (!ensured?.group) return { ok: false, error: '无法创建数据库分组。' };
    settings.charBookOverrides ||= {};
    settings.assignments[name] = ensured.group.id;
    if (isCharBound) {
        settings.charBookOverrides[name] = 'exclude_from_char';
    } else if (settings.charBookOverrides[name] === 'include_in_char') {
        delete settings.charBookOverrides[name];
    }
    return { ok: true, name, group: ensured.group, created: ensured.created };
}

/** Collect primary and character-bound worldbook names from classification and live host bindings. */
export function getCharacterBookBindingSets({
    classification = null, settings = null, characters = getCharactersInMemory(), charLore = getCharLoreEntries(),
} = {}) {
    const primary = new Set();
    const bound = new Set();
    const add = (set, value) => {
        const clean = String(value ?? '').trim().toLowerCase();
        if (clean) set.add(clean);
        return clean;
    };
    const byName = classification?.byName;
    if (byName) {
        const metas = typeof byName.values === 'function' ? [...byName.values()] : Object.values(byName);
        for (const meta of metas) {
            const name = String(meta?.realName ?? '').trim();
            if (!name) continue;
            const owners = Array.isArray(meta.charOwners) ? meta.charOwners.filter((owner) => owner && !owner.orphan) : [];
            if (meta.isCharBound || owners.length > 0) add(bound, name);
            if (owners.some((owner) => owner.source === 'primary')) add(primary, name);
        }
    }
    for (const card of Array.isArray(characters) ? characters : []) {
        const avatar = String(card?.avatar ?? '').trim();
        const cached = settings?.cachedCharBindings?.[avatar];
        const primaryName = card?.shallow
            ? cached?.primary
            : (card?.data?.extensions?.world || cached?.primary);
        if (primaryName) {
            add(primary, primaryName);
            add(bound, primaryName);
        }
        const embedded = card?.shallow
            ? cached?.embedded
            : (card?.data?.character_book?.name || cached?.embedded);
        if (embedded) add(bound, embedded);
    }
    for (const entry of Array.isArray(charLore) ? charLore : []) {
        for (const book of Array.isArray(entry?.extraBooks) ? entry.extraBooks : []) add(bound, book);
    }
    return { primary, bound };
}

/** Filter dedicated database books by manual-assignment and primary-worldbook protection. */
export function filterDedicatedDatabaseCandidates(dedicatedNames, {
    settings = {}, classification = null, characters, charLore,
} = {}) {
    const { primary, bound } = getCharacterBookBindingSets({ classification, settings, characters, charLore });
    const candidates = [];
    const skippedPrimary = [];
    const skippedAssigned = [];
    const seen = new Set();
    for (const rawName of Array.isArray(dedicatedNames) ? dedicatedNames : []) {
        const name = String(rawName ?? '').trim();
        if (!name || seen.has(name)) continue;
        seen.add(name);
        if (settings?.assignments?.[name]) {
            skippedAssigned.push(name);
        } else if (primary.has(name.toLowerCase())) {
            skippedPrimary.push(name);
        } else {
            candidates.push({ name, isCharBound: bound.has(name.toLowerCase()) });
        }
    }
    return { candidates, skippedPrimary, skippedAssigned };
}

/** Sequentially scan for dedicated database worldbooks, releasing each raw payload before the next read. */
export async function scanDedicatedDatabaseWorldbooks({
    worldNames = getWorldNames(),
    readBook = (name, options) => fetchWorldInfoUncached(name, { ...options, bypassInFlight: true }),
    signal,
    onProgress,
    settings = {},
    classification = null,
    characters,
    charLore,
    yieldMs = isLowMemMobile() ? 12 : 0,
} = {}) {
    // WHY: Skip protected books before any I/O. Progress counts only eligible reads.
    const filtered = filterDedicatedDatabaseCandidates(worldNames, { settings, classification, characters, charLore });
    const names = filtered.candidates.map(item => item.name);
    const dedicatedNames = [];
    const failed = [];
    let done = 0;
    for (const name of names) {
        if (signal?.aborted) break;
        if (typeof onProgress === 'function') {
            try { onProgress({ done, total: names.length, currentName: name }); } catch { /* ignore */ }
        }
        let payload = null;
        try {
            payload = await readBook(name, { signal });
            if (signal?.aborted) break;
            if (isDedicatedDatabaseWorldbookPayload(payload)) dedicatedNames.push(name);
        } catch (err) {
            if (!signal?.aborted) failed.push({ name, error: String(err?.message || err) });
        } finally {
            payload = null;
        }
        done += 1;
        if (typeof onProgress === 'function') {
            try { onProgress({ done, total: names.length, currentName: name }); } catch { /* ignore */ }
        }
        if (!signal?.aborted && yieldMs > 0 && done % 8 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const dedicated = new Set(dedicatedNames);
    filtered.candidates = filtered.candidates.filter(item => dedicated.has(item.name));
    return { ...filtered, dedicatedNames, failed, done, total: names.length, cancelled: Boolean(signal?.aborted) };
}

/** Assign selected unassigned dedicated books to the WBO 「数据库」 group, never overwriting manual groups. */
export function assignDatabaseBooksToGroup(settings, bookNames, {
    classification = null, characters, charLore,
} = {}) {
    if (!settings || typeof settings !== 'object') return { ok: false, error: '设置不可用。', assigned: [], skipped: [] };
    const { primary, bound } = getCharacterBookBindingSets({ classification, settings, characters, charLore });
    const names = [...new Set((Array.isArray(bookNames) ? bookNames : [])
        .map((name) => String(name ?? '').trim()).filter(Boolean))];
    const assigned = [];
    const skipped = [];
    let group = null;
    let created = false;
    for (const name of names) {
        if (settings.assignments?.[name]) {
            skipped.push({ name, reason: 'assigned' });
            continue;
        }
        if (primary.has(name.toLowerCase())) {
            skipped.push({ name, reason: 'primary' });
            continue;
        }
        const result = assignBookToDatabaseGroup(settings, name, { isCharBound: bound.has(name.toLowerCase()) });
        if (result.ok) {
            assigned.push(name);
            if (!group) group = result.group;
            if (result.created) created = true;
        } else {
            skipped.push({ name, reason: result.reason || 'error' });
        }
    }
    return { ok: true, group, created, assigned, skipped };
}

export const DB_CLEANUP_PREVIEW_PAGE_SIZE = 30;
const DB_PREVIEW_RECORD_SEP = '\u0000';

const DB_CATEGORY_LABELS = {
    summary: '纪要与总结', people: '人物', index: '索引', custom: '自定义表格',
    control: '控制项', imported: '外部导入', database: '数据库条目',
};

export function encodeDbPreviewRecordId(bookName, uid) {
    return `${String(bookName ?? '')}${DB_PREVIEW_RECORD_SEP}${String(uid ?? '')}`;
}

export function decodeDbPreviewRecordId(recordId) {
    const raw = String(recordId ?? '');
    const sepIdx = raw.indexOf(DB_PREVIEW_RECORD_SEP);
    if (sepIdx < 0) return { bookName: '', uid: '' };
    return { bookName: raw.slice(0, sepIdx), uid: raw.slice(sepIdx + 1) };
}

export function renderCleanupPreviewItemsHtml(bookName, entries, { offset = 0, limit = DB_CLEANUP_PREVIEW_PAGE_SIZE } = {}) {
    const slice = entries.slice(offset, offset + limit);
    return slice.map((entry) => `<li class="wbo-db-cleanup-preview-item">${renderEntryPreviewCardHtml({
        recordId: encodeDbPreviewRecordId(bookName, entry.uid),
        title: entry.title,
        badges: [DB_CATEGORY_LABELS[entry.category] || entry.category || '数据库条目'],
        className: 'wbo-db-epc-item',
        actions: [{ id: 'copy', label: '复制正文' }],
    })}</li>`).join('');
}

function renderCleanupBookHtml(book, { checked = true, importedChecked = false, entryPager = null } = {}) {
    const def = Array.isArray(book.defaultEntries) ? book.defaultEntries : [];
    const imported = Array.isArray(book.importedEntries) ? book.importedEntries : [];
    const meta = Array.isArray(book.metaEntries) ? book.metaEntries : [];
    const preview = (kind, entries) => {
        const key = 'db-entries:' + JSON.stringify([book.name, kind]);
        const pageEntries = entryPager ? entryPager.slice(key, entries) : entries.slice(0, DB_CLEANUP_PREVIEW_PAGE_SIZE);
        return `<ul class="wbo-db-cleanup-preview" data-db-preview-list="${kind}">${renderCleanupPreviewItemsHtml(book.name, pageEntries, { limit: pageEntries.length })}</ul><div data-db-cleanup-more>${entryPager?.render(key) || ''}</div>`;

    };
    const badges = [
        def.length ? `<span class="wbo-db-badge is-clean" data-db-cleanup-default-count="${def.length}">待删 ${def.length} 条</span>` : '',
        imported.length ? `<span class="wbo-db-badge is-imported">保留导入 ${imported.length} 条</span>` : '',
        meta.length ? `<span class="wbo-db-badge is-agent" data-db-cleanup-meta-count="${meta.length}">保留注释 ${meta.length} 条</span>` : '',
    ].join('');
    const details = (kind, label, entries) => `<details class="wbo-db-preview" data-db-preview="${kind}">
        <summary><span class="wbo-db-preview-label">${esc(label)}</span><span class="wbo-db-preview-count">${entries.length}</span></summary>
        ${preview(kind, entries)}
    </details>`;
    return `<section class="wbo-card wbo-db-cleanup-book" data-db-cleanup-book="${esc(book.name)}">
        <div class="wbo-db-book-head">
            <label class="wbo-check-line wbo-db-book-title">
                <input type="checkbox" data-db-cleanup-book-check="${esc(book.name)}"${checked ? ' checked' : ''}>
                <strong>${esc(book.name)}</strong>
            </label>
            <div class="wbo-db-badges">${badges}</div>
        </div>
        ${def.length ? details('default', `查看待清理的 ${def.length} 条`, def) : ''}
        ${imported.length ? `<label class="wbo-check-line wbo-db-subcheck">
                <input type="checkbox" data-db-cleanup-imported-check="${esc(book.name)}"${importedChecked ? ' checked' : ''}>
                <span>连同外部导入资料一起清理（${imported.length} 条）</span>
            </label>${details('imported', `查看外部导入的 ${imported.length} 条`, imported)}` : ''}
    </section>`;
}

/** Open the maintenance dialog. Called only through the settings button's dynamic import. */
export async function openDatabaseCleanupModal(options = {}) {
    let closed = false;
    let busy = false;
    let scanController = null, scopePicker = null;
    let applyController = null;
    let previewCtrl = null;
    let results = [];
    const bookPager = createPagedList({ pageSize: 10 });
    const entryPager = createPagedList();
    const checkedBooks = new Set(), checkedImported = new Set();

    const runtimeApiPresent = Boolean(globalThis.AutoCardUpdaterAPI || globalThis.window?.AutoCardUpdaterAPI);
    const runtimeHintHtml = runtimeApiPresent
        ? `<div class="wbo-db-runtime-hint" data-db-cleanup-runtime-hint role="note">${esc(RUNTIME_HINT)}</div>`
        : '';
    const { modal } = createSubModal('清理数据库残留条目', `
        <div class="wbo-step-scroll wbo-db-cleanup-body">
            ${runtimeHintHtml}
            <p class="wbo-db-subtitle" data-db-cleanup-intro>默认只删除数据库插件自动生成的条目，角色原有条目与外部导入资料都会保留。</p>
            <div data-db-cleanup-scope></div>
            <div class="wbo-db-status" data-db-cleanup-progress role="status">准备扫描全部世界书…</div>
            <div class="wbo-db-list" data-db-cleanup-results></div>
            <div class="wbo-card wbo-db-option-card" data-db-cleanup-meta-card>
                <label class="wbo-check-line wbo-db-agent-toggle">
                    <input type="checkbox" data-db-cleanup-strip-meta>
                    <span>同时清除角色条目中的 Agent / Skill 注释块</span>
                </label>
                <div class="wbo-db-note">仅移除注释标记，绝不删除角色条目本身（默认不勾选）。</div>
            </div>
            <div class="wbo-db-status wbo-db-result" data-db-cleanup-result role="status"></div>
        </div>
        <div class="wbo-modal-footer wbo-pinned-footer wbo-db-cleanup-footer">
            <button type="button" class="wbo-btn wbo-db-cleanup-rescan" data-db-cleanup-rescan>重新扫描</button>
            <div class="wbo-db-cleanup-footer-actions">
                <button type="button" class="wbo-btn" data-db-cleanup-save-copy title="不动原书，新建干净副本" disabled>另存纯净新书</button>
                <button type="button" class="wbo-btn wbo-btn-primary" data-db-cleanup-apply title="在原世界书中删除所选条目" disabled>直接清理原书</button>
            </div>
        </div>
    `, {
        stack: true, wide: true, pinnedLayout: true, windowClass: 'wbo-db-cleanup-modal',
        onCleanup: () => {
            closed = true; scopePicker?.dispose();
            previewCtrl?.dispose();
            scanController?.abort();
            applyController?.abort();
            results = [];
        },
    });
    const progressEl = modal.querySelector('[data-db-cleanup-progress]');
    const resultsEl = modal.querySelector('[data-db-cleanup-results]');
    const resultEl = modal.querySelector('[data-db-cleanup-result]');
    const stripMetaInput = modal.querySelector('[data-db-cleanup-strip-meta]');
    const rescanBtn = modal.querySelector('[data-db-cleanup-rescan]');
    const saveCopyBtn = modal.querySelector('[data-db-cleanup-save-copy]');
    const applyBtn = modal.querySelector('[data-db-cleanup-apply]');

    const syncMountedSelections = () => {
        for (const box of resultsEl?.querySelectorAll('[data-db-cleanup-book-check]') || []) {
            const name = box.getAttribute('data-db-cleanup-book-check');
            box.checked ? checkedBooks.add(name) : checkedBooks.delete(name);
        }
        for (const box of resultsEl?.querySelectorAll('[data-db-cleanup-imported-check]') || []) {
            const name = box.getAttribute('data-db-cleanup-imported-check');
            box.checked ? checkedImported.add(name) : checkedImported.delete(name);
        }
    };
    const collectSelections = () => {
        syncMountedSelections();
        return results.map(book => {
            const bookChecked = checkedBooks.has(book.name);
            return {
                name: book.name, selected: bookChecked,
                cleanupDefault: bookChecked && book.defaultEntries.length > 0,
                cleanupImported: bookChecked && checkedImported.has(book.name) && book.importedEntries.length > 0,
                stripAgentMeta: bookChecked && Boolean(stripMetaInput?.checked) && book.metaEntries.length > 0,
            };
        });
    };
    const renderResults = () => {
        if (!resultsEl) return;
        previewCtrl?.resetCache();
        resultsEl.innerHTML = results.length ? bookPager.slice('db-books', results).map(book =>
            renderCleanupBookHtml(book, { checked: checkedBooks.has(book.name), importedChecked: checkedImported.has(book.name), entryPager })
        ).join('') + bookPager.render('db-books') : '<div class="wbo-db-empty" data-db-cleanup-empty>未发现数据库清理条目。</div>';
    };
    const hasEffectiveSelection = () => collectSelections().some((item) => item.cleanupDefault || item.cleanupImported || item.stripAgentMeta);
    const hasCheckedBook = () => collectSelections().some((item) => item.selected);
    const syncActionState = () => {
        if (applyBtn) applyBtn.disabled = closed || busy || !hasEffectiveSelection();
        if (saveCopyBtn) saveCopyBtn.disabled = closed || busy || !hasCheckedBook();
        if (rescanBtn) {
            rescanBtn.textContent = scanController ? '停止扫描' : '重新扫描';
            rescanBtn.disabled = closed || (busy && !scanController) || Boolean(scanController?.signal.aborted);
        }
    };

    let scope=readScanScope(getSettings(),'cleanup');
    scopePicker=mountScanScopePicker(modal.querySelector('[data-db-cleanup-scope]'),{key:'cleanup',scope,onChange:next=>{
        scope=next;scanController?.abort();scanController=null;busy=false;results=[];checkedBooks.clear();checkedImported.clear();bookPager.reset();entryPager.reset();renderResults();syncActionState();
        if(resultEl)resultEl.textContent='';if(progressEl) progressEl.textContent='范围已更改，请重新扫描';
    }});
    const runScan = async () => {
        if (closed || busy) return;
        busy = true;
        results = [];
        checkedBooks.clear(); checkedImported.clear(); bookPager.reset(); entryPager.reset();
        previewCtrl?.resetCache();
        scanController?.abort();
        const generation = scanController = new AbortController();
        if (resultsEl) resultsEl.innerHTML = '';
        if (resultEl) resultEl.textContent = '';
        if (progressEl) progressEl.textContent = '正在扫描全部世界书…';
        syncActionState();
        try {
            const snapshot=resolveLiveScanScope(scope);
            if(!snapshot.valid){renderResults();if(progressEl)progressEl.textContent=snapshot.reason;return;}
            const scan = await scanDatabaseCleanupWorldbooks({
                worldNames: snapshot.names,
                signal: generation.signal,
                onProgress: ({ done, total, currentName }) => {
                    if (closed || scanController!==generation || !progressEl) return;
                    progressEl.textContent = `正在扫描 ${done}/${total}：${currentName}`;
                },
            });
            if (closed || scanController!==generation) return;
            results = scan.results;
            for (const book of results) checkedBooks.add(book.name);
            renderResults();
            if (progressEl) {
                progressEl.textContent = scan.cancelled
                    ? '已停止扫描，保留已扫结果。'
                    : `扫描完成：找到 ${scan.results.length} 本含数据库残留条目的世界书${scan.failed.length ? `，${scan.failed.length} 本读取失败` : ''}。`;
            }
        } catch (err) {
            if (!closed && scanController===generation && progressEl) progressEl.textContent = `扫描失败：${err?.message || '读取世界书出错'}`;
        } finally {
            if (scanController===generation) { scanController=null; busy=false; if(!closed)syncActionState(); }
        }
    };

    const runApply = async () => {
        if (closed || busy) return;
        const selections = collectSelections().filter((item) => item.cleanupDefault || item.cleanupImported || item.stripAgentMeta);
        if (selections.length === 0) return;
        busy = true; scopePicker?.setDisabled(true);
        applyController?.abort();
        applyController = new AbortController();
        if (resultEl) resultEl.textContent = '正在逐本清理并写回…';
        syncActionState();
        try {
            const outcome = await cleanDatabaseWorldbooks(selections, { signal: applyController.signal });
            if (closed) return;
            const stats = `清理了 ${outcome.cleanedBooks} 本世界书、共 ${outcome.cleanedEntries} 条`;
            if (resultEl) {
                resultEl.textContent = outcome.failedBooks.length
                    ? `${stats}；${outcome.failedBooks.length} 本失败：${outcome.failedBooks[0].error}`
                    : `${stats}。`;
            }
            showToast(outcome.failedBooks.length ? 'warning' : 'success', outcome.failedBooks.length ? resultEl.textContent : stats);
        } catch (err) {
            if (!closed && resultEl) resultEl.textContent = `清理失败：${err?.message || '写入世界书出错'}`;
        } finally {
            busy = false; scopePicker?.setDisabled(false);
            if (!closed) syncActionState();
        }
    };

    const runSaveCopies = async () => {
        if (closed || busy) return;
        const selections = collectSelections().filter((item) => item.selected);
        if (selections.length === 0) return;
        busy = true; scopePicker?.setDisabled(true);
        applyController?.abort();
        applyController = new AbortController();
        if (resultEl) resultEl.textContent = '正在逐本另存纯净副本（原世界书不会改动）…';
        syncActionState();
        try {
            const outcome = await saveDatabasePureCopies(selections, { signal: applyController.signal });
            if (closed) return;
            const stats = `已另存 ${outcome.savedBooks} 本纯净副本，共 ${outcome.savedEntries} 条（原世界书未改动）`;
            if (resultEl) {
                resultEl.textContent = outcome.failedBooks.length
                    ? `${stats}；${outcome.failedBooks.length} 本失败：${outcome.failedBooks[0].error}`
                    : `${stats}。`;
            }
            showToast(outcome.failedBooks.length ? 'warning' : 'success', outcome.failedBooks.length ? resultEl.textContent : stats);
        } catch (err) {
            if (!closed && resultEl) resultEl.textContent = `另存纯净副本失败：${err?.message || '写入新世界书出错'}`;
        } finally {
            busy = false; scopePicker?.setDisabled(false);
            if (!closed) syncActionState();
        }
    };

    previewCtrl = createEntryPreviewController({
        container: resultsEl,
        loadText: async (recordId, signal) => {
            const { bookName, uid } = decodeDbPreviewRecordId(recordId);
            if (!bookName) return '';
            const payload = await fetchWorldInfoUncached(bookName, { bypassInFlight: true, signal });
            if (signal?.aborted) return '';
            const entries = entryValues(payload?.entries);
            const match = entries.find((item) => String(item?.uid ?? '') === uid);
            return match ? String(match.content ?? '') : '（未在最新世界书中找到该条目）';
        },
        onAction: async ({ actionId, loadText }) => {
            if (actionId !== 'copy' || closed) return;
            const loaded = await loadText();
            if (closed || loaded.aborted) return;
            if (!loaded.ok) { showToast('error', loaded.error || '读取正文失败'); return; }
            if (await copyTextToClipboard(loaded.text)) {
                showToast('success', '已复制条目正文');
                return;
            }
            showToast('warning', '复制失败，请展开后手动复制');
        },
    });

    bookPager.bind(resultsEl, () => {
        syncMountedSelections();
        renderResults();
        if (resultsEl) resultsEl.scrollTop = 0;
        syncActionState();
    });
    entryPager.bind(resultsEl, key => {
        const [bookName, kind] = JSON.parse(key.slice('db-entries:'.length));
        const book = results.find(item => item.name === bookName);
        const card = [...resultsEl.querySelectorAll('[data-db-cleanup-book]')].find(el => el.getAttribute('data-db-cleanup-book') === bookName);
        const details = card?.querySelector(`[data-db-preview="${kind}"]`);
        if (!book || !details) return;
        const entries = kind === 'imported' ? book.importedEntries : book.defaultEntries;
        const pageEntries = entryPager.slice(key, entries);
        const list = details.querySelector('[data-db-preview-list]');
        for (const card of list?.querySelectorAll('[data-epc-card]') || []) {
            previewCtrl?.resetCache(card.getAttribute('data-epc-card'));
        }
        if (list) { list.innerHTML = renderCleanupPreviewItemsHtml(bookName, pageEntries, { limit: pageEntries.length }); list.scrollTop = 0; }
        const controls = details.querySelector('[data-db-cleanup-more]');
        if (controls) controls.innerHTML = entryPager.render(key);
    });

    modal.addEventListener('change', () => { if (!closed) syncActionState(); });
    rescanBtn?.addEventListener('click', () => {
        if (!scanController) return void runScan();
        scanController.abort();
        syncActionState();
    });
    saveCopyBtn?.addEventListener('click', () => { void runSaveCopies(); });
    applyBtn?.addEventListener('click', () => { void runApply(); });
    await runScan();
}

/** Open the dedicated-database worldbook grouping dialog. Only reachable via a lazy settings import. */
export async function openDatabaseGroupingModal() {
    let closed = false;
    let busy = false;
    let scanController = null, scopePicker = null;
    let results = [];
    const groupingPager = createPagedList();
    const groupSelection = new Set();

    let skippedPrimary = [];
    let skippedAssigned = [];
    const snapshot = _callbacks?.getState?.() || {};
    const initialSettings = snapshot.settings || {};
    const initialClassification = snapshot.classification || null;
    const { modal } = createSubModal('归类数据库专用世界书', `
        <div class="wbo-step-scroll wbo-db-grouping-body">
            <p class="wbo-db-subtitle">仅列出整本都由数据库条目组成的世界书；普通设定、Agent 接管条目、已有手动分组或角色主世界书会自动跳过。</p>
            <div data-db-group-scope></div>
            <div class="wbo-db-status" data-db-group-progress role="status">准备扫描全部世界书…</div>
            <div class="wbo-db-list" data-db-group-results></div>
            <div class="wbo-db-status wbo-db-skipped" data-db-group-skipped></div>
            <div class="wbo-db-status wbo-db-result" data-db-group-result role="status"></div>
        </div>
        <div class="wbo-modal-footer wbo-footer-pair">
            <button type="button" class="wbo-btn" data-db-group-rescan>重新扫描</button>
            <button type="button" class="wbo-btn wbo-btn-primary" data-db-group-apply disabled>归入『数据库』分组</button>
        </div>
    `, {
        stack: true, wide: true, pinnedLayout: true, windowClass: 'wbo-db-grouping-modal',
        onCleanup: () => {
            closed = true; scopePicker?.dispose();
            scanController?.abort();
            results = [];
            skippedPrimary = [];
            skippedAssigned = [];
        },
    });
    const progressEl = modal.querySelector('[data-db-group-progress]');
    const resultsEl = modal.querySelector('[data-db-group-results]');
    const skippedEl = modal.querySelector('[data-db-group-skipped]');
    const resultEl = modal.querySelector('[data-db-group-result]');
    const rescanBtn = modal.querySelector('[data-db-group-rescan]');
    const applyBtn = modal.querySelector('[data-db-group-apply]');

    const syncGroupSelection = () => {
        for (const box of resultsEl?.querySelectorAll('[data-db-group-book-check]') || []) {
            const name = box.getAttribute('data-db-group-book-check');
            box.checked ? groupSelection.add(name) : groupSelection.delete(name);
        }
    };
    const renderCandidates = () => {
        if (!resultsEl) return;
        resultsEl.innerHTML = results.length > 0
            ? groupingPager.slice("db-grouping", results).map((candidate) => `<section class="wbo-card wbo-db-grouping-book" data-db-group-book="${esc(candidate.name)}">
                <div class="wbo-db-book-head">
                    <label class="wbo-check-line wbo-db-book-title">
                        <input type="checkbox" data-db-group-book-check="${esc(candidate.name)}"${groupSelection.has(candidate.name) ? ' checked' : ''}>
                        <strong>${esc(candidate.name)}</strong>
                    </label>
                    <div class="wbo-db-badges"><span class="wbo-db-badge is-clean">数据库专用</span></div>
                </div>
                ${candidate.isCharBound ? '<div class="wbo-db-note">角色附加世界书：归入后将保持在「数据库」分组，不会被自动移回角色分组。</div>' : ''}
            </section>`).join('') + groupingPager.render('db-grouping')
            : '<div class="wbo-db-empty" data-db-group-empty>未发现可归类的数据库专用世界书。</div>';
    };
    const syncActionState = () => {
        syncGroupSelection();
        const selected = groupSelection.size > 0;
        if (applyBtn) applyBtn.disabled = closed || busy || !selected;
        if (rescanBtn) {
            rescanBtn.textContent = scanController ? '停止扫描' : '重新扫描';
            rescanBtn.disabled = closed || (busy && !scanController) || Boolean(scanController?.signal.aborted);
        }
    };
    let scope=readScanScope(getSettings(),'databaseGrouping');
    scopePicker=mountScanScopePicker(modal.querySelector('[data-db-group-scope]'),{key:'databaseGrouping',scope,onChange:next=>{
        scope=next;scanController?.abort();scanController=null;busy=false;results=[];groupSelection.clear();groupingPager.reset();skippedPrimary=[];skippedAssigned=[];if(skippedEl)skippedEl.textContent="";renderCandidates();syncActionState();
        if(resultEl)resultEl.textContent='';if(progressEl) progressEl.textContent='范围已更改，请重新扫描';
    }});
    const runScan = async () => {
        if (closed || busy) return;
        busy = true;
        results = [];
        groupSelection.clear(); groupingPager.reset();
        skippedPrimary = [];
        skippedAssigned = [];
        scanController?.abort();
        const generation = scanController = new AbortController();
        if (resultsEl) resultsEl.innerHTML = '';
        if (skippedEl) skippedEl.textContent = '';
        if (resultEl) resultEl.textContent = '';
        if (progressEl) progressEl.textContent = '正在顺序扫描世界书…';
        syncActionState();
        try {
            const liveState = _callbacks?.getState?.() || {};
            const snapshot=resolveLiveScanScope(scope);
            if(!snapshot.valid){renderCandidates();if(progressEl)progressEl.textContent=snapshot.reason;return;}
            const scan = await scanDedicatedDatabaseWorldbooks({
                worldNames: snapshot.names,
                signal: generation.signal,
                settings: liveState.settings || initialSettings,
                classification: liveState.classification || initialClassification,
                onProgress: ({ done, total, currentName }) => {
                    if (!closed && scanController===generation && progressEl) progressEl.textContent = `正在扫描 ${done}/${total}：${currentName}`;
                },
            });
            if (closed || scanController!==generation) return;
            results = scan.candidates;
            skippedPrimary = scan.skippedPrimary;
            skippedAssigned = scan.skippedAssigned;
            for (const candidate of results) groupSelection.add(candidate.name);
            renderCandidates();
            if (progressEl) {
                progressEl.textContent = scan.cancelled
                    ? '已停止扫描，保留已扫结果。'
                    : `扫描完成：找到 ${results.length} 本可归类的数据库专用世界书${scan.failed.length ? `，${scan.failed.length} 本读取失败` : ''}。`;
            }
            if (skippedEl) {
                const skippedNotes = [];
                if (skippedPrimary.length) skippedNotes.push(`已跳过角色主世界书 ${skippedPrimary.length} 本：${skippedPrimary.join('、')}`);
                if (skippedAssigned.length) skippedNotes.push(`已跳过已有手动分组 ${skippedAssigned.length} 本：${skippedAssigned.join('、')}`);
                skippedEl.textContent = skippedNotes.join('；');
            }
        } catch (err) {
            if (!closed && scanController===generation && progressEl) progressEl.textContent = `扫描失败：${err?.message || '读取世界书出错'}`;
        } finally {
            if (scanController===generation) { scanController=null; busy=false; if(!closed)syncActionState(); }
        }
    };
    const runApply = async () => {
        if (closed || busy) return;
        syncGroupSelection();
        const selectedNames = [...groupSelection];
        if (selectedNames.length === 0) {
            showToast('warning', '请先勾选要归类的世界书');
            return;
        }
        const liveState = _callbacks?.getState?.() || {};
        const settings = liveState.settings || initialSettings;
        if (!settings || typeof settings !== 'object') {
            showToast('error', '当前插件设置不可用，无法归类。');
            return;
        }
        const assignment = assignDatabaseBooksToGroup(settings, selectedNames, {
            classification: liveState.classification || initialClassification,
        });
        if (assignment.assigned.length === 0) {
            showToast('warning', '没有可归类的世界书（可能已有手动分组或为角色主世界书）');
            return;
        }
        busy = true; scopePicker?.setDisabled(true);
        syncActionState();
        try {
            if (typeof _callbacks?.onMutation === 'function') await _callbacks.onMutation({ save: true });
            else saveSettings();
            if (closed) return;
            const assigned = new Set(assignment.assigned);
            results = results.filter(candidate => !assigned.has(candidate.name));
            for (const name of assigned) groupSelection.delete(name);
            renderCandidates();
            if (resultEl) resultEl.textContent = `已将 ${assignment.assigned.length} 本世界书归入「数据库」分组：${assignment.assigned.join('、')}`;
            showToast('success', `已将 ${assignment.assigned.length} 本世界书归入「数据库」分组`);
        } catch (err) {
            if (!closed) showToast('error', `保存分组设置失败：${err?.message || err}`);
        } finally {
            busy = false; scopePicker?.setDisabled(false);
            if (!closed) syncActionState();
        }
    };

    groupingPager.bind(resultsEl, () => { syncGroupSelection(); renderCandidates(); syncActionState(); });
    modal.addEventListener('change', () => { if (!closed) syncActionState(); });
    rescanBtn?.addEventListener('click', () => {
        if (!scanController) return void runScan();
        scanController.abort();
        syncActionState();
    });
    applyBtn?.addEventListener('click', () => { void runApply(); });
    await runScan();
}

/** Remove only this book's WBO assignment records; optionally drop the freshly created empty database group. */
function cleanupDatabaseMemoryBookGroupRecord(settings, bookName, { groupId = '', removeEmptyGroup = false } = {}) {
    if (!settings || typeof settings !== 'object') return false;
    let changed = false;
    const assignedGroupId = String(settings.assignments?.[bookName] || groupId || '').trim();
    if (settings.assignments && typeof settings.assignments === 'object' && Object.hasOwn(settings.assignments, bookName)) {
        delete settings.assignments[bookName];
        changed = true;
    }
    if (settings.charBookOverrides && typeof settings.charBookOverrides === 'object' && Object.hasOwn(settings.charBookOverrides, bookName)) {
        delete settings.charBookOverrides[bookName];
        changed = true;
    }
    if (removeEmptyGroup && assignedGroupId && Array.isArray(settings.groups)) {
        const index = settings.groups.findIndex((group) => String(group?.id ?? '') === assignedGroupId && String(group?.name ?? '') === DATABASE_GROUP_NAME);
        const stillAssigned = Object.values(settings.assignments || {}).some((value) => String(value ?? '').trim() === assignedGroupId);
        if (index >= 0 && !stillAssigned) {
            settings.groups.splice(index, 1);
            changed = true;
            if (settings.pausedGroupStates && typeof settings.pausedGroupStates === 'object') delete settings.pausedGroupStates[assignedGroupId];
            if (Array.isArray(settings.pinnedGroupIds)) settings.pinnedGroupIds = settings.pinnedGroupIds.filter((id) => id !== assignedGroupId);
            if (Array.isArray(settings.nativeGroupOrder)) settings.nativeGroupOrder = settings.nativeGroupOrder.filter((id) => id !== assignedGroupId);
            if (Array.isArray(settings.nativeMixOrder)) settings.nativeMixOrder = settings.nativeMixOrder.filter((token) => token !== `g:${assignedGroupId}`);
        }
    }
    return changed;
}

/** Compact success dialog for the one-click database memory worldbook flow. */
export function openDatabaseMemoryCreatedDialog(bookName, {
    toast = showToast,
    avatar = getCurrentCharacterAvatar(),
    createdGroup = false,
    groupId = '',
    unbindExtra = unbindExtraWorldbookFromChar,
    deleteBook = deleteWorldbooksFromHost,
    getAppSettings = () => _callbacks?.getState?.()?.settings || null,
    saveAppSettings = async () => {
        if (typeof _callbacks?.onMutation === 'function') await _callbacks.onMutation({ save: true });
        else saveSettings();
    },
} = {}) {
    const name = String(bookName ?? '').trim();
    let copyFeedbackTimer = null;
    let actionInFlight = false;
    let overlay = null;
    const created = createSubModal('数据库记忆世界书已创建', `
        <div class="wbo-step-scroll wbo-db-memory-created">
            <p class="wbo-db-subtitle">已创建并作为当前角色的附加世界书挂载：</p>
            <div class="wbo-db-memory-book-name" data-db-memory-book-name>${esc(name)}</div>
            <p class="wbo-db-note wbo-db-memory-guidance">前往数据库插件，将『写入目标世界书』选为此书即可</p>
        </div>
        <div class="wbo-modal-footer wbo-db-memory-footer">
            <button type="button" class="wbo-btn wbo-btn-danger-ghost wbo-db-memory-undo" data-wbo-danger-role="footer-secondary" data-db-memory-undo>撤销创建</button>
            <button type="button" class="wbo-btn wbo-db-memory-copy" data-db-memory-copy-name>复制书名</button>
            <button type="button" class="wbo-btn wbo-btn-primary wbo-db-memory-done" data-db-memory-done>关闭</button>
        </div>
    `, {
        stack: true, small: true, autoHeight: true, windowClass: 'wbo-db-memory-created-modal',
        closeProtection: {
            isProtected: () => actionInFlight,
            requestClose: () => {
                if (!actionInFlight && overlay?.isConnected) closeSubModal({ overlay });
            },
        },
        onCleanup: () => {
            if (copyFeedbackTimer) {
                clearTimeout(copyFeedbackTimer);
                copyFeedbackTimer = null;
            }
        },
    });
    const modal = created?.modal;
    overlay = created?.overlay;
    const undoBtn = modal.querySelector('[data-db-memory-undo]');
    const copyBtn = modal.querySelector('[data-db-memory-copy-name]');
    const doneBtn = modal.querySelector('[data-db-memory-done]');
    const copyLabel = copyBtn?.textContent?.trim() || '复制书名';
    copyBtn?.addEventListener('click', async () => {
        if (actionInFlight || copyBtn.disabled) return;
        copyBtn.disabled = true;
        let copied = false;
        try { copied = await copyTextToClipboard(name); } finally { copyBtn.disabled = false; }
        toast(copied ? 'success' : 'warning', copied ? '已复制书名' : '复制失败，请手动复制书名');
        if (!copied) return;
        copyBtn.textContent = '已复制';
        if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer);
        copyFeedbackTimer = setTimeout(() => {
            copyFeedbackTimer = null;
            if (copyBtn.isConnected) copyBtn.textContent = copyLabel;
        }, 1400);
    });
    doneBtn?.addEventListener('click', () => {
        if (actionInFlight) return;
        closeSubModal({ overlay });
    });
    undoBtn?.addEventListener('click', async () => {
        if (actionInFlight) return;
        const cleanAvatar = String(avatar ?? '').trim();
        if (!cleanAvatar) {
            toast('warning', '找不到当前角色，暂时无法撤销创建');
            return;
        }
        actionInFlight = true;
        const undoLabel = undoBtn.textContent;
        undoBtn.disabled = true;
        undoBtn.textContent = '正在撤销…';
        if (copyBtn) copyBtn.disabled = true;
        if (doneBtn) doneBtn.disabled = true;
        try {
            const unbindResult = await unbindExtra(cleanAvatar, name, { exactCharLoreName: charaFileName(cleanAvatar) });
            if (!unbindResult?.ok) {
                toast('error', `撤销失败：${unbindResult?.error || '解除附加世界书挂载失败'}`);
                return;
            }
            const deleteResult = await deleteBook([name]);
            const deleted = Array.isArray(deleteResult?.deleted)
                ? deleteResult.deleted.some((item) => sameWorldbookName(item, name))
                : Boolean(deleteResult?.ok ?? deleteResult === true);
            if (!deleted) {
                const detail = deleteResult?.failed?.[0]?.error || deleteResult?.error || '删除新建世界书失败';
                toast('error', `撤销失败：${detail}`);
                return;
            }
            const settings = getAppSettings();
            if (settings && typeof settings === 'object') {
                cleanupDatabaseMemoryBookGroupRecord(settings, name, {
                    groupId,
                    removeEmptyGroup: Boolean(createdGroup),
                });
            }
            await saveAppSettings();
            toast('success', '已撤销创建并解除挂载');
            closeSubModal({ overlay, force: true });
        } catch (err) {
            toast('error', `撤销失败：${err?.message || err}`);
        } finally {
            actionInFlight = false;
            if (undoBtn.isConnected) {
                undoBtn.disabled = false;
                undoBtn.textContent = undoLabel;
            }
            if (copyBtn?.isConnected) copyBtn.disabled = false;
            if (doneBtn?.isConnected) doneBtn.disabled = false;
        }
    });
    return { overlay, modal };
}

function getCharacterBoundExtraBooks(avatar, charLore = getCharLoreEntries()) {
    const cleanAvatar = String(avatar ?? '').trim();
    if (!cleanAvatar) return [];
    const stem = cleanAvatar.replace(/\.[^/.]+$/, '');
    const wanted = new Set([cleanAvatar.toLowerCase(), stem.toLowerCase()]);
    const books = [];
    const seen = new Set();
    for (const entry of Array.isArray(charLore) ? charLore : []) {
        if (!entry || typeof entry !== 'object') continue;
        const names = [entry.name, entry.avatar]
            .filter((value) => typeof value === 'string' && value.trim())
            .map((value) => value.trim());
        const matchesCharacter = names.some((name) => {
            const candidateStem = name.replace(/\.[^/.]+$/, '');
            return wanted.has(name.toLowerCase()) || wanted.has(candidateStem.toLowerCase());
        });
        if (!matchesCharacter) continue;
        for (const value of Array.isArray(entry.extraBooks) ? entry.extraBooks : []) {
            const book = String(value ?? '').trim();
            if (!book || seen.has(book)) continue;
            seen.add(book);
            books.push(book);
        }
    }
    return books;
}

function findExistingDatabaseMemoryBooks({ baseName, settings, extraBooks }) {
    const books = Array.isArray(extraBooks) ? extraBooks : [];
    if (books.length === 0) return [];
    const groups = Array.isArray(settings?.groups) ? settings.groups : [];
    const databaseGroupIds = new Set(groups
        .filter((group) => String(group?.name ?? '').trim() === DATABASE_GROUP_NAME)
        .map((group) => String(group?.id ?? '').trim())
        .filter(Boolean));
    const assignments = settings?.assignments && typeof settings.assignments === 'object' ? settings.assignments : {};
    const existing = [];
    const seen = new Set();
    for (const value of books) {
        const book = String(value ?? '').trim();
        if (!book || seen.has(book)) continue;
        const assignedGroup = String(assignments[book] ?? '').trim();
        const memoryName = book === baseName || book.startsWith(baseName) || book.includes('数据库记忆');
        const inDatabaseGroup = Boolean(assignedGroup && (databaseGroupIds.has(assignedGroup) || assignedGroup === DATABASE_GROUP_NAME));
        if (!memoryName && !inDatabaseGroup) continue;
        seen.add(book);
        existing.push(book);
    }
    return existing;
}

/** Confirm whether to create another memory book when this character already has one bound. */
export function openDatabaseMemoryDuplicateDialog(existingBooks, { toast = showToast } = {}) {
    const books = (Array.isArray(existingBooks) ? existingBooks : [])
        .map((name) => String(name ?? '').trim())
        .filter(Boolean);
    return new Promise((resolve) => {
        let settled = false;
        let copyFeedbackTimer = null;
        let overlay = null;
        const modalRef = createSubModal('当前角色已绑定数据库记忆书', `
            <div class="wbo-step-scroll wbo-db-memory-created wbo-db-memory-duplicate">
                <p class="wbo-db-subtitle">当前角色已绑定以下数据库记忆书：</p>
                <div class="wbo-db-memory-existing-list">
                    ${books.map((book) => `<div class="wbo-db-memory-book-name" data-db-memory-existing-book>${esc(book)}</div>`).join('')}
                </div>
                <p class="wbo-db-note">同一角色通常只需绑定 1 本记忆书，切换对话时数据库会自动更新内容；同时绑定多本可能造成串记忆。</p>
            </div>
            <div class="wbo-modal-footer wbo-db-memory-footer">
                <button type="button" class="wbo-btn wbo-db-memory-duplicate-copy" data-db-memory-duplicate-copy>复制已有书名</button>
                <button type="button" class="wbo-btn" data-db-memory-duplicate-cancel>取消</button>
                <button type="button" class="wbo-btn wbo-btn-primary" data-db-memory-duplicate-continue>仍要新建</button>
            </div>
        `, {
            stack: true, small: true, autoHeight: true, windowClass: 'wbo-db-memory-duplicate-modal',
            onCleanup: () => {
                if (copyFeedbackTimer) {
                    clearTimeout(copyFeedbackTimer);
                    copyFeedbackTimer = null;
                }
                if (!settled) {
                    settled = true;
                    resolve(false);
                }
            },
        });
        overlay = modalRef.overlay;
        const modal = modalRef.modal;
        const finish = (proceed) => {
            if (settled) return;
            settled = true;
            resolve(Boolean(proceed));
            closeSubModal({ overlay });
        };
        const copyBtn = modal.querySelector('[data-db-memory-duplicate-copy]');
        const copyLabel = copyBtn?.textContent?.trim() || '复制已有书名';
        copyBtn?.addEventListener('click', async () => {
            if (settled || copyBtn.disabled || books.length === 0) return;
            copyBtn.disabled = true;
            let copied = false;
            try { copied = await copyTextToClipboard(books[0]); } finally { if (copyBtn.isConnected) copyBtn.disabled = false; }
            if (settled) return;
            if (!copied) {
                toast('warning', '复制失败，请手动复制书名');
                return;
            }
            copyBtn.textContent = '已复制';
            toast('success', '已复制');
            if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer);
            copyFeedbackTimer = setTimeout(() => {
                copyFeedbackTimer = null;
                if (copyBtn.isConnected) copyBtn.textContent = copyLabel;
            }, 1400);
        });
        modal.querySelector('[data-db-memory-duplicate-cancel]')?.addEventListener('click', () => finish(false));
        modal.querySelector('[data-db-memory-duplicate-continue]')?.addEventListener('click', () => finish(true));
    });
}

/**
 * One-click creation of a role's dedicated database memory worldbook:
 * create a unique empty book under write lock, attach as EXTRA (never primary), then assign to WBO 「数据库」.
 */
export async function createDatabaseMemoryWorldbookForCurrentCharacter(options = {}) {
    if (databaseMemoryCreationInFlight) return { ok: false, reason: 'busy' };
    databaseMemoryCreationInFlight = true;
    try {
        return await createDatabaseMemoryWorldbookUnlocked(options);
    } finally {
        databaseMemoryCreationInFlight = false;
    }
}

async function createDatabaseMemoryWorldbookUnlocked({
    avatar = getCurrentCharacterAvatar(),
    characters = getCharactersInMemory(),
    getLatestNames = fetchWorldbookDirectoryNames,
    getKnownNames = getWorldNames,
    saveBook = saveWorldbookPayload,
    bindExtra = bindWorldbookToCharacter,
    getAppSettings = () => _callbacks?.getState?.()?.settings || null,
    saveAppSettings = async () => {
        if (typeof _callbacks?.onMutation === 'function') await _callbacks.onMutation({ save: true });
        else saveSettings();
    },
    getCharExtraBooks = (characterAvatar) => getCharacterBoundExtraBooks(characterAvatar, getCharLoreEntries()),
    confirmDuplicate = openDatabaseMemoryDuplicateDialog,
    toast = showToast,
    openCreatedDialog = openDatabaseMemoryCreatedDialog,
} = {}) {
    const cleanAvatar = String(avatar ?? '').trim();
    const card = (Array.isArray(characters) ? characters : []).find((item) => String(item?.avatar ?? '').trim() === cleanAvatar) || null;
    if (!cleanAvatar || !card) {
        toast('warning', '请先进入一个角色对话后再创建');
        return { ok: false, reason: 'no-character' };
    }
    const displayName = String(card.name || card.data?.name || cleanAvatar.replace(/\.[^.]+$/, '')).trim();
    const safeName = displayName.replace(/[\\/:*?"<>|\r\n\t]+/g, '_').trim() || '角色';
    const baseName = `${safeName}-数据库记忆`;
    let existingBooks = [];
    try {
        const currentSettings = getAppSettings();
        const boundExtraBooks = await getCharExtraBooks(cleanAvatar, currentSettings);
        existingBooks = findExistingDatabaseMemoryBooks({
            baseName,
            settings: currentSettings,
            extraBooks: boundExtraBooks,
        });
    } catch { existingBooks = []; }
    if (existingBooks.length > 0) {
        let proceed = false;
        try {
            const decision = await confirmDuplicate(existingBooks, { safeName, baseName, charName: displayName });
            proceed = decision === true || decision?.proceed === true || decision?.confirmed === true || decision?.ok === true;
        } catch { proceed = false; }
        if (!proceed) return { ok: false, reason: 'existing-cancelled', existingBooks };
    }
    let targetName = '';
    let created = false;
    const reservedDirectoryNames = new Set();
    for (let attempt = 0; attempt < 8; attempt += 1) {
        let knownNames = [];
        try {
            const known = getKnownNames();
            if (Array.isArray(known)) knownNames = known;
        } catch { /* the locked directory read remains the write authority */ }
        targetName = resolveUniqueWorldbookName(baseName, [...knownNames, ...reservedDirectoryNames]);
        if (!targetName) {
            toast('error', '无法生成数据库记忆世界书名称。');
            return { ok: false, reason: 'name' };
        }
        const locked = await withWorldbookWriteLock(targetName, async () => {
            let inside = null;
            try { inside = await getLatestNames(); } catch { /* a failed directory read must block the write */ }
            if (!Array.isArray(inside)) {
                return { ok: false, error: '无法核对最新世界书目录，已阻止新建数据库记忆世界书。' };
            }
            if (inside.some((name) => sameWorldbookName(name, targetName))) return { collision: true, directoryNames: inside };
            try {
                await saveBook(targetName, { entries: {} });
            } catch (err) {
                return { ok: false, error: `新建世界书「${targetName}」失败：${err?.message || err}` };
            }
            return { ok: true, worldName: targetName };
        });
        if (locked.collision) {
            for (const name of locked.directoryNames || []) reservedDirectoryNames.add(name);
            continue;
        }
        if (!locked.ok) {
            toast('error', locked.error);
            return { ok: false, reason: 'create', error: locked.error };
        }
        targetName = locked.worldName || targetName;
        created = true;
        break;
    }
    if (!created) {
        toast('error', '无法生成不重名的数据库记忆世界书名称。');
        return { ok: false, reason: 'name' };
    }

    let bindResult;
    try {
        bindResult = await bindExtra(cleanAvatar, targetName, { kind: 'extra' });
    } catch (err) {
        bindResult = { ok: false, error: err?.message || String(err) };
    }
    if (!bindResult?.ok) {
        const error = bindResult?.error || '挂载附加世界书失败';
        toast('error', `已创建「${targetName}」，但挂载失败：${error}`);
        return { ok: false, reason: 'bind', worldName: targetName, error };
    }

    const settings = getAppSettings();
    if (!settings || typeof settings !== 'object') {
        toast('error', `已创建并挂载「${targetName}」，但无法读取插件设置，未归入「数据库」分组。`);
        return { ok: false, reason: 'settings', worldName: targetName };
    }
    const assignment = assignBookToDatabaseGroup(settings, targetName, { isCharBound: true });
    if (!assignment.ok) {
        toast('error', `已创建并挂载「${targetName}」，但归入「数据库」分组失败：${assignment.error || '设置不可用'}`);
        return { ok: false, reason: 'assign', worldName: targetName };
    }
    try {
        await saveAppSettings();
    } catch (err) {
        toast('error', `已创建并挂载「${targetName}」，但保存分组设置失败：${err?.message || err}`);
        return { ok: false, reason: 'save', worldName: targetName };
    }
    let dialog = null;
    try {
        dialog = await openCreatedDialog(targetName, {
            avatar: cleanAvatar,
            createdGroup: Boolean(assignment.created),
            groupId: assignment.group?.id || '',
        });
    } catch { /* Creation succeeded; dialog is supplementary. */ }
    return {
        ok: true, worldName: targetName, avatar: cleanAvatar, charName: displayName,
        group: assignment.group, createdGroup: Boolean(assignment.created), dialog,
    };
}
