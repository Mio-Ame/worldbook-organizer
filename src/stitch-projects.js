/**
 * Persistent storage and snapshot/restore planner for Stitch Workbench Projects (`src/stitch-projects.js`).
 *
 * Stores project snapshots independently in IndexedDB (falling back safely to localStorage, then
 * in-memory storage if unavailable) so multi-hundred-entry drafts never bloat SillyTavern's global
 * `settings.json` or trigger host file writes.
 */

import { deepClone } from './core.js';
import { discoverPresetPromptGroups, extractPresetEntriesForStitch } from './core/stitch.js';
import { extractWorldbookEntriesForStitchFromPayload } from './host.js';
import { stitchDraftKey } from './stitch-draft.js';
import { isLowMemMobile } from './core/env.js';

const DB_NAME = 'wbo_stitch_projects_db';
const DB_VERSION = 1;
const STORE_NAME = 'projects';
const LS_FALLBACK_KEY = 'wbo_stitch_projects_v1';
// ~2 MiB UTF-16 safety cap so localStorage fallback never starves WebKit's 5 MiB shared origin quota.
const LS_FALLBACK_MAX_CHARS = 1_000_000;

function safeLocalStorage(override) {
    if (override !== undefined) return override;
    try {
        return globalThis.localStorage ?? null;
    } catch {
        return null;
    }
}

function generateProjectId() {
    const ts = Date.now().toString(36);
    const rand = Math.random().toString(36).slice(2, 8);
    return `sp_${ts}_${rand}`;
}

function normalizeKind(kind) {
    if (kind === 'preset') return 'preset';
    if (kind === 'favorites') return 'favorites';
    return 'worldbook';
}

function normalizeScrollEntries(entries) {
    if (!Array.isArray(entries)) return [];
    const out = [];
    for (const pair of entries) {
        if (!Array.isArray(pair) || pair.length < 2) continue;
        const key = String(pair[0] ?? '').trim();
        const pos = Number(pair[1]);
        if (key && Number.isFinite(pos) && pos >= 0) out.push([key, pos]);
    }
    return out;
}

function normalizeWorkspace(raw = {}, fallback = {}) {
    const leftKind = normalizeKind(raw.leftKind ?? fallback.leftKind);
    const rightKind = normalizeKind(raw.rightKind ?? fallback.rightKind);
    const leftBrowseKind = normalizeKind(raw.leftBrowseKind ?? leftKind);
    const rightBrowseKind = normalizeKind(raw.rightBrowseKind ?? rightKind);
    const leftTarget = String(raw.leftTarget ?? fallback.leftTarget ?? '').trim();
    const rightTarget = String(raw.rightTarget ?? fallback.rightTarget ?? '').trim();
    const ratio = Number(raw.splitRatio);
    const normFilter = (val) => (val === 'only' || val === 'modified' || val === 'same' ? val : 'all');
    const normChoice = (val) => (val === 'copy' || val === 'overwrite' || val === 'skip' ? val : '');
    return {
        leftKind,
        rightKind,
        leftBrowseKind,
        rightBrowseKind,
        leftTarget,
        rightTarget,
        leftStatusFilter: normFilter(raw.leftStatusFilter),
        rightStatusFilter: normFilter(raw.rightStatusFilter),
        leftOnlyEnabled: Boolean(raw.leftOnlyEnabled),
        rightOnlyEnabled: Boolean(raw.rightOnlyEnabled),
        leftQuery: String(raw.leftQuery ?? ''),
        rightQuery: String(raw.rightQuery ?? ''),
        leftCollapsedGroups: Array.isArray(raw.leftCollapsedGroups)
            ? [...new Set(raw.leftCollapsedGroups.map((x) => String(x ?? '').trim()).filter(Boolean))]
            : [],
        rightCollapsedGroups: Array.isArray(raw.rightCollapsedGroups)
            ? [...new Set(raw.rightCollapsedGroups.map((x) => String(x ?? '').trim()).filter(Boolean))]
            : [],
        leftScrollMem: normalizeScrollEntries(raw.leftScrollMem),
        rightScrollMem: normalizeScrollEntries(raw.rightScrollMem),
        splitRatio: Number.isFinite(ratio) ? Math.min(75, Math.max(25, ratio)) : 50,
        duplicateChoice: normChoice(raw.duplicateChoice),
    };
}

function normalizeDraftEntry(raw, { clone = true } = {}) {
    if (!raw || typeof raw !== 'object') return null;
    const copy = (value) => (clone ? deepClone(value) : value);
    const kind = raw.kind === 'preset' ? 'preset' : 'worldbook';
    const name = String(raw.name ?? '').trim();
    if (!name) return null;
    const key = String(raw.key || stitchDraftKey(kind, name));
    const basePayload = raw.basePayload && typeof raw.basePayload === 'object' ? copy(raw.basePayload) : null;
    const draftPayload = raw.draftPayload && typeof raw.draftPayload === 'object' ? copy(raw.draftPayload) : basePayload;
    if (!basePayload && !draftPayload) return null;
    return {
        key,
        kind,
        name,
        basePayload: basePayload || copy(draftPayload),
        draftPayload: draftPayload || copy(basePayload),
        dirty: Boolean(raw.dirty),
        pendingWbGroupAssigns: Array.isArray(raw.pendingWbGroupAssigns) ? copy(raw.pendingWbGroupAssigns) : [],
    };
}

function parseVirtualKey(key, rawKind, rawName) {
    const cleanKey = String(key ?? '').trim();
    const sep = cleanKey.indexOf('::');
    const inferredKind = sep > 0 ? cleanKey.slice(0, sep) : rawKind;
    const inferredName = sep > 0 ? cleanKey.slice(sep + 2) : rawName;
    const kind = inferredKind === 'preset' ? 'preset' : 'worldbook';
    const name = String(rawName || inferredName || '').trim();
    return { key: cleanKey || stitchDraftKey(kind, name), kind, name };
}

function normalizeVirtualEntry(raw, { clone = true } = {}) {
    if (!raw || typeof raw !== 'object') return null;
    const copy = (value) => (clone ? deepClone(value) : value);
    const { key, kind, name } = parseVirtualKey(raw.key, raw.kind, raw.name);
    if (!name) return null;
    return {
        key,
        kind,
        name,
        rawPayload: raw.rawPayload && typeof raw.rawPayload === 'object' ? copy(raw.rawPayload) : null,
        entries: Array.isArray(raw.entries) ? copy(raw.entries) : [],
        groupConfig: raw.groupConfig && typeof raw.groupConfig === 'object' ? copy(raw.groupConfig) : null,
        missingFromHost: Boolean(raw.missingFromHost),
        hadUnsavedDraft: Boolean(raw.hadUnsavedDraft),
    };
}

function normalizeProjectRecord(raw = {}, { clone = true } = {}) {
    const workspace = normalizeWorkspace(raw.workspace, raw);
    const drafts = (Array.isArray(raw.drafts) ? raw.drafts : []).map((item) => normalizeDraftEntry(item, { clone })).filter(Boolean);
    const undoStack = Array.isArray(raw.undoStack) ? (clone ? deepClone(raw.undoStack) : raw.undoStack) : [];
    const virtualTargets = (Array.isArray(raw.virtualTargets) ? raw.virtualTargets : []).map((item) => normalizeVirtualEntry(item, { clone })).filter(Boolean);
    const now = Date.now();
    const createdAt = Number.isFinite(Number(raw.createdAt)) && Number(raw.createdAt) > 0 ? Number(raw.createdAt) : now;
    const updatedAt = Number.isFinite(Number(raw.updatedAt)) && Number(raw.updatedAt) > 0 ? Number(raw.updatedAt) : createdAt;
    const cleanName = String(raw.name ?? '').trim().slice(0, 80) || '未命名缝合项目';
    return {
        schemaVersion: 1,
        id: String(raw.id ?? '').trim(),
        name: cleanName,
        createdAt,
        updatedAt,
        leftKind: workspace.leftKind,
        leftTarget: workspace.leftTarget,
        rightKind: workspace.rightKind,
        rightTarget: workspace.rightTarget,
        workspace,
        drafts,
        undoStack,
        virtualTargets,
        meta: {
            dirtyDraftCount: drafts.filter((d) => d.dirty).length,
            undoCount: undoStack.length,
            virtualCount: virtualTargets.length,
        },
    };
}

function sortProjectsNewestFirst(list) {
    return [...list].sort((a, b) => (b.updatedAt - a.updatedAt) || String(b.id).localeCompare(String(a.id)));
}

function summarizeProjectRecord(raw = {}) {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.id ?? '').trim();
    if (!id) return null;
    const workspace = raw.workspace && typeof raw.workspace === 'object' ? raw.workspace : raw;
    const leftKind = normalizeKind(raw.leftKind ?? workspace.leftKind);
    const rightKind = normalizeKind(raw.rightKind ?? workspace.rightKind);
    const leftTarget = String(raw.leftTarget ?? workspace.leftTarget ?? '').trim();
    const rightTarget = String(raw.rightTarget ?? workspace.rightTarget ?? '').trim();
    const now = Date.now();
    const createdAt = Number.isFinite(Number(raw.createdAt)) && Number(raw.createdAt) > 0 ? Number(raw.createdAt) : now;
    const updatedAt = Number.isFinite(Number(raw.updatedAt)) && Number(raw.updatedAt) > 0 ? Number(raw.updatedAt) : createdAt;
    const cleanName = String(raw.name ?? '').trim().slice(0, 80) || '未命名缝合项目';
    const rawMeta = raw.meta && typeof raw.meta === 'object' ? raw.meta : null;
    const dirtyDraftCount = rawMeta && Number.isFinite(Number(rawMeta.dirtyDraftCount))
        ? Number(rawMeta.dirtyDraftCount)
        : (Array.isArray(raw.drafts) ? raw.drafts.filter((d) => d && d.dirty).length : 0);
    const undoCount = rawMeta && Number.isFinite(Number(rawMeta.undoCount))
        ? Number(rawMeta.undoCount)
        : (Array.isArray(raw.undoStack) ? raw.undoStack.length : 0);
    const virtualCount = rawMeta && Number.isFinite(Number(rawMeta.virtualCount))
        ? Number(rawMeta.virtualCount)
        : (Array.isArray(raw.virtualTargets) ? raw.virtualTargets.length : 0);
    return {
        schemaVersion: 1,
        id,
        name: cleanName,
        createdAt,
        updatedAt,
        leftKind,
        leftTarget,
        rightKind,
        rightTarget,
        meta: {
            dirtyDraftCount,
            undoCount,
            virtualCount,
        },
    };
}

function openIndexedDb(idb) {
    return new Promise((resolve, reject) => {
        let req;
        try {
            req = idb.open(DB_NAME, DB_VERSION);
        } catch (err) {
            reject(err);
            return;
        }
        if (!req) {
            reject(new Error('IndexedDB open returned empty request'));
            return;
        }
        req.onupgradeneeded = () => {
            try {
                const db = req.result;
                if (db && !db.objectStoreNames?.contains?.(STORE_NAME)) {
                    db.createObjectStore(STORE_NAME, { keyPath: 'id' });
                }
            } catch (err) {
                reject(err);
            }
        };
        req.onsuccess = () => {
            const db = req.result;
            if (!db) {
                reject(new Error('IndexedDB opened without database instance'));
                return;
            }
            try {
                db.onversionchange = () => {
                    try { db.close?.(); } catch { /* ignore */ }
                };
            } catch { /* ignore */ }
            resolve(db);
        };
        req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
        req.onblocked = () => reject(new Error('IndexedDB open blocked'));
    });
}

function runIdbRequest(tx, reqFactory) {
    return new Promise((resolve, reject) => {
        let settled = false;
        let resultValue;
        let hasResult = false;
        const finishOk = (val) => {
            if (settled) return;
            settled = true;
            resolve(val);
        };
        const finishErr = (err) => {
            if (settled) return;
            settled = true;
            reject(err || new Error('IndexedDB transaction failed'));
        };

        let req;
        try {
            req = reqFactory();
        } catch (err) {
            finishErr(err);
            return;
        }
        if (!req) {
            finishErr(new Error('IndexedDB request failed'));
            return;
        }

        const hasTxCompleteHook = tx && 'oncomplete' in tx && tx.mode === 'readwrite';
        req.onsuccess = () => {
            hasResult = true;
            resultValue = req.result;
            if (!hasTxCompleteHook) finishOk(resultValue);
        };
        req.onerror = () => finishErr(req.error);
        if (tx) {
            tx.oncomplete = () => finishOk(hasResult ? resultValue : req.result);
            tx.onerror = () => finishErr(tx.error || req.error);
            tx.onabort = () => finishErr(tx.error || new Error('IndexedDB transaction aborted'));
        }
    });
}

/**
 * Create an isolated persistent store for Stitch Workbench projects.
 * Prefers IndexedDB, falls back to localStorage, then to in-memory storage.
 */
export function createStitchProjectStore({ indexedDB, localStorage, maxLocalStorageChars = LS_FALLBACK_MAX_CHARS } = {}) {
    const lsMaxChars = Number.isFinite(Number(maxLocalStorageChars)) && Number(maxLocalStorageChars) > 0
        ? Math.floor(Number(maxLocalStorageChars))
        : LS_FALLBACK_MAX_CHARS;
    const idbFactory = indexedDB !== undefined ? indexedDB : (globalThis.indexedDB ?? null);
    const lsStorage = safeLocalStorage(localStorage);
    const memoryMap = new Map();
    let dbPromise = null;
    let idbDisabled = !idbFactory || typeof idbFactory.open !== 'function';
    let lastBackend = idbDisabled ? (lsStorage ? 'localStorage' : 'memory') : 'indexedDB';
    let fallbackWriteQueue = Promise.resolve();

    function runFallbackWriteSerialized(task) {
        const run = fallbackWriteQueue.then(task, task);
        fallbackWriteQueue = run.then(() => {}, () => {});
        return run;
    }

    async function getDb() {
        if (idbDisabled) return null;
        if (!dbPromise) {
            dbPromise = openIndexedDb(idbFactory).catch(() => {
                dbPromise = null;
                idbDisabled = true;
                return null;
            });
        }
        const db = await dbPromise;
        if (!db) {
            idbDisabled = true;
            return null;
        }
        try {
            db.onclose = () => { dbPromise = null; };
        } catch { /* ignore */ }
        return db;
    }

    function readFallbackList() {
        if (lastBackend === 'memory') {
            return sortProjectsNewestFirst([...memoryMap.values()].map((row) => normalizeProjectRecord(row, { clone: true })));
        }
        if (lsStorage) {
            try {
                const raw = lsStorage.getItem(LS_FALLBACK_KEY);
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (Array.isArray(parsed)) {
                        return sortProjectsNewestFirst(parsed.map((row) => normalizeProjectRecord(row, { clone: false })).filter((p) => p.id));
                    }
                }
                lastBackend = 'localStorage';
                return [];
            } catch { /* fall through to memory */ }
        }
        lastBackend = 'memory';
        return sortProjectsNewestFirst([...memoryMap.values()].map((row) => normalizeProjectRecord(row, { clone: true })));
    }

    function readFallbackSummaries() {
        if (lastBackend === 'memory') {
            return sortProjectsNewestFirst([...memoryMap.values()].map(summarizeProjectRecord).filter(Boolean));
        }
        if (lsStorage) {
            try {
                const raw = lsStorage.getItem(LS_FALLBACK_KEY);
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (Array.isArray(parsed)) {
                        lastBackend = 'localStorage';
                        return sortProjectsNewestFirst(parsed.map(summarizeProjectRecord).filter(Boolean));
                    }
                }
                lastBackend = 'localStorage';
                return [];
            } catch { /* fall through to memory */ }
        }
        lastBackend = 'memory';
        return sortProjectsNewestFirst([...memoryMap.values()].map(summarizeProjectRecord).filter(Boolean));
    }

    function writeFallbackList(list) {
        const normalized = sortProjectsNewestFirst(list.map((item) => normalizeProjectRecord(item, { clone: false })).filter((p) => p.id));
        if (lsStorage) {
            try {
                const serialized = JSON.stringify(normalized);
                if (serialized.length > lsMaxChars) {
                    throw new Error(`localStorage fallback payload exceeded safety cap (${serialized.length} > ${lsMaxChars} chars)`);
                }
                lsStorage.setItem(LS_FALLBACK_KEY, serialized);
                lastBackend = 'localStorage';
                return { ok: true, backend: 'localStorage' };
            } catch (err) {
                // Storage quota exceeded or restricted mode: fall back to memory map.
                memoryMap.clear();
                for (const item of normalized) memoryMap.set(item.id, normalizeProjectRecord(item, { clone: true }));
                lastBackend = 'memory';
                return { ok: true, backend: 'memory', warning: err?.message || 'localStorage write failed' };
            }
        }
        memoryMap.clear();
        for (const item of normalized) memoryMap.set(item.id, normalizeProjectRecord(item, { clone: true }));
        lastBackend = 'memory';
        return { ok: true, backend: 'memory', warning: 'browser storage unavailable' };
    }

    async function idbGetAllRecords(db) {
        const tx = db.transaction([STORE_NAME], 'readonly');
        const store = tx.objectStore(STORE_NAME);
        if (typeof store.getAll === 'function') {
            const rows = await runIdbRequest(tx, () => store.getAll());
            return Array.isArray(rows) ? rows : [];
        }
        return new Promise((resolve, reject) => {
            const rows = [];
            const req = store.openCursor();
            req.onsuccess = (ev) => {
                const cursor = ev?.target?.result || req.result;
                if (cursor) {
                    rows.push(cursor.value);
                    cursor.continue();
                } else {
                    resolve(rows);
                }
            };
            req.onerror = () => reject(req.error || new Error('Cursor read failed'));
        });
    }

    async function idbGetAllSummaries(db) {
        const tx = db.transaction([STORE_NAME], 'readonly');
        const store = tx.objectStore(STORE_NAME);
        if (typeof store.openCursor === 'function') {
            return new Promise((resolve, reject) => {
                const summaries = [];
                let req;
                try {
                    req = store.openCursor();
                } catch (err) {
                    reject(err);
                    return;
                }
                req.onsuccess = (ev) => {
                    const cursor = ev?.target?.result || req.result;
                    if (cursor) {
                        const summary = summarizeProjectRecord(cursor.value);
                        if (summary) summaries.push(summary);
                        cursor.continue();
                    } else {
                        resolve(summaries);
                    }
                };
                req.onerror = () => reject(req.error || new Error('Cursor read failed'));
            });
        }
        const rows = await idbGetAllRecords(db);
        return rows.map(summarizeProjectRecord).filter(Boolean);
    }

    async function list() {
        const db = await getDb();
        if (db) {
            try {
                const rows = await idbGetAllRecords(db);
                lastBackend = 'indexedDB';
                return sortProjectsNewestFirst(rows.map((row) => normalizeProjectRecord(row, { clone: false })).filter((p) => p.id));
            } catch {
                dbPromise = null;
                idbDisabled = true;
            }
        }
        return readFallbackList();
    }

    async function listSummaries() {
        const db = await getDb();
        if (db) {
            try {
                const rows = await idbGetAllSummaries(db);
                lastBackend = 'indexedDB';
                return sortProjectsNewestFirst(rows);
            } catch {
                dbPromise = null;
                idbDisabled = true;
            }
        }
        return readFallbackSummaries();
    }

    async function get(id) {
        const cleanId = String(id ?? '').trim();
        if (!cleanId) return null;
        const db = await getDb();
        if (db) {
            try {
                const tx = db.transaction([STORE_NAME], 'readonly');
                const store = tx.objectStore(STORE_NAME);
                const row = await runIdbRequest(tx, () => store.get(cleanId));
                lastBackend = 'indexedDB';
                return row ? normalizeProjectRecord(row, { clone: false }) : null;
            } catch {
                dbPromise = null;
                idbDisabled = true;
            }
        }
        return readFallbackList().find((item) => item.id === cleanId) || null;
    }

    async function save(snapshotInput, { overwriteId = '' } = {}) {
        const cleanName = String(snapshotInput?.name ?? '').trim().slice(0, 80);
        if (!cleanName) {
            return { ok: false, error: '请输入缝合项目名称' };
        }
        const targetOverwriteId = String(overwriteId ?? '').trim();
        const db = await getDb();
        if (db) {
            const existing = targetOverwriteId ? await get(targetOverwriteId) : null;
            const now = Date.now();
            const record = normalizeProjectRecord({
                ...(snapshotInput || {}),
                id: existing ? existing.id : (String(snapshotInput?.id ?? '').trim() || generateProjectId()),
                name: cleanName,
                createdAt: existing ? existing.createdAt : now,
                updatedAt: now,
            }, { clone: false });
            try {
                const tx = db.transaction([STORE_NAME], 'readwrite');
                const store = tx.objectStore(STORE_NAME);
                await runIdbRequest(tx, () => store.put(record));
                lastBackend = 'indexedDB';
                return { ok: true, project: record, backend: 'indexedDB' };
            } catch {
                dbPromise = null;
                idbDisabled = true;
            }
        }

        return runFallbackWriteSerialized(() => {
            const listNow = readFallbackList();
            const existing = targetOverwriteId ? (listNow.find((item) => item.id === targetOverwriteId) || null) : null;
            const now = Date.now();
            const record = normalizeProjectRecord({
                ...(snapshotInput || {}),
                id: existing ? existing.id : (String(snapshotInput?.id ?? '').trim() || generateProjectId()),
                name: cleanName,
                createdAt: existing ? existing.createdAt : now,
                updatedAt: now,
            }, { clone: false });
            const idx = listNow.findIndex((item) => item.id === record.id);
            if (idx >= 0) listNow[idx] = record;
            else listNow.unshift(record);
            const written = writeFallbackList(listNow);
            if (!written.ok) return { ok: false, error: '保存缝合项目失败' };
            return {
                ok: true,
                project: record,
                backend: written.backend,
                storageFallback: written.backend === 'memory',
                persistenceWarning: written.backend === 'memory' ? '项目仅保存在当前页面内存中，关闭或刷新后会丢失。' : '',
            };
        });
    }

    async function rename(id, newName) {
        const cleanId = String(id ?? '').trim();
        const cleanName = String(newName ?? '').trim().slice(0, 80);
        if (!cleanId) return { ok: false, error: '无效的项目标识' };
        if (!cleanName) return { ok: false, error: '项目名称不能为空' };
        const db = await getDb();
        if (db) {
            const existing = await get(cleanId);
            if (!existing) return { ok: false, error: '未找到要重命名的缝合项目' };
            const updated = normalizeProjectRecord({
                ...existing,
                name: cleanName,
                createdAt: existing.createdAt,
                updatedAt: Date.now(),
            }, { clone: false });
            try {
                const tx = db.transaction([STORE_NAME], 'readwrite');
                const store = tx.objectStore(STORE_NAME);
                await runIdbRequest(tx, () => store.put(updated));
                lastBackend = 'indexedDB';
                return { ok: true, project: updated, backend: 'indexedDB' };
            } catch {
                dbPromise = null;
                idbDisabled = true;
            }
        }

        return runFallbackWriteSerialized(() => {
            const listNow = readFallbackList();
            const idx = listNow.findIndex((item) => item.id === cleanId);
            if (idx < 0) return { ok: false, error: '未找到要重命名的缝合项目' };
            const existing = listNow[idx];
            const updated = normalizeProjectRecord({
                ...existing,
                name: cleanName,
                createdAt: existing.createdAt,
                updatedAt: Date.now(),
            }, { clone: false });
            listNow[idx] = updated;
            const written = writeFallbackList(listNow);
            if (!written.ok) return { ok: false, error: '重命名缝合项目失败' };
            return {
                ok: true,
                project: updated,
                backend: written.backend,
                storageFallback: written.backend === 'memory',
                persistenceWarning: written.backend === 'memory' ? '项目仅保存在当前页面内存中，关闭或刷新后会丢失。' : '',
            };
        });
    }

    async function remove(id) {
        const cleanId = String(id ?? '').trim();
        if (!cleanId) return { ok: false, error: '无效的项目标识' };
        const db = await getDb();
        if (db) {
            try {
                const tx = db.transaction([STORE_NAME], 'readwrite');
                const store = tx.objectStore(STORE_NAME);
                await runIdbRequest(tx, () => store.delete(cleanId));
                lastBackend = 'indexedDB';
                return { ok: true, deletedId: cleanId, backend: 'indexedDB' };
            } catch {
                dbPromise = null;
                idbDisabled = true;
            }
        }

        return runFallbackWriteSerialized(() => {
            const nextList = readFallbackList().filter((item) => item.id !== cleanId);
            const written = writeFallbackList(nextList);
            if (!written.ok) return { ok: false, error: '删除缝合项目失败' };
            return {
                ok: true,
                deletedId: cleanId,
                backend: written.backend,
                storageFallback: written.backend === 'memory',
                persistenceWarning: written.backend === 'memory' ? '项目仅保存在当前页面内存中，关闭或刷新后会丢失。' : '',
            };
        });
    }

    return {
        list,
        listSummaries,
        get,
        save,
        rename,
        remove,
        getBackend: () => lastBackend,
    };
}

let _defaultStore = null;

function getDefaultStore() {
    if (!_defaultStore) _defaultStore = createStitchProjectStore();
    return _defaultStore;
}

export const listStitchProjects = () => getDefaultStore().list();
export const listStitchProjectSummaries = () => getDefaultStore().listSummaries();
export const getStitchProject = (id) => getDefaultStore().get(id);
export const saveStitchProject = (snapshot, options) => getDefaultStore().save(snapshot, options);
export const renameStitchProject = (id, newName) => getDefaultStore().rename(id, newName);
export const deleteStitchProject = (id) => getDefaultStore().remove(id);

/**
 * Capture the complete Stitch Workbench state (panes, filters, collapse/scroll memory,
 * unsaved drafts, undo stack, and temporary virtual targets) into a serializable project snapshot.
 */
export function captureStitchProjectSnapshot({ name = '', id = '', state = {}, session = {} } = {}) {
    const workspace = normalizeWorkspace({
        leftKind: state.leftKind,
        rightKind: state.rightKind,
        leftBrowseKind: state.leftBrowseKind,
        rightBrowseKind: state.rightBrowseKind,
        leftTarget: state.leftTarget,
        rightTarget: state.rightTarget,
        leftStatusFilter: state.leftStatusFilter,
        rightStatusFilter: state.rightStatusFilter,
        leftOnlyEnabled: state.leftOnlyEnabled,
        rightOnlyEnabled: state.rightOnlyEnabled,
        leftQuery: state.leftQuery,
        rightQuery: state.rightQuery,
        leftCollapsedGroups: [...(state.leftCollapsedGroups || [])],
        rightCollapsedGroups: [...(state.rightCollapsedGroups || [])],
        leftScrollMem: [...(state.leftScrollMem?.entries?.() || [])],
        rightScrollMem: [...(state.rightScrollMem?.entries?.() || [])],
        splitRatio: state.splitRatio,
        duplicateChoice: session.duplicateChoice,
    });

    const activeKeys = new Set();
    for (const [k, t] of [[workspace.leftKind, workspace.leftTarget], [workspace.rightKind, workspace.rightTarget]]) {
        if ((k === 'worldbook' || k === 'preset') && t) {
            activeKeys.add(stitchDraftKey(k, t));
        }
    }

    const drafts = [];
    const seenDraftKeys = new Set();
    const draftMap = session.drafts instanceof Map ? session.drafts : new Map();
    for (const [k, rec] of draftMap.entries()) {
        if (!rec || typeof rec !== 'object') continue;
        const key = String(k || stitchDraftKey(rec.kind, rec.name));
        if (!rec.dirty && !activeKeys.has(key)) continue;
        if (seenDraftKeys.has(key)) continue;
        const normalized = normalizeDraftEntry({
            key,
            kind: rec.kind,
            name: rec.name,
            basePayload: rec.basePayload,
            draftPayload: rec.draftPayload,
            dirty: rec.dirty,
            pendingWbGroupAssigns: rec.pendingWbGroupAssigns,
        });
        if (normalized) {
            seenDraftKeys.add(key);
            drafts.push(normalized);
        }
    }

    const virtualTargets = [];
    const vMap = state.virtualTargets instanceof Map ? state.virtualTargets : new Map();
    for (const [k, val] of vMap.entries()) {
        const normalized = normalizeVirtualEntry({ key: k, ...(val || {}) });
        if (normalized) virtualTargets.push(normalized);
    }

    // The workbench's live undo stack can contain repeated full payload snapshots. Persist only a
    // short tail on desktop; on low-memory phones persist drafts without serializing undo payloads.
    const undoSource = Array.isArray(session.undoStack) ? session.undoStack : [];
    const undoStack = isLowMemMobile() ? [] : deepClone(undoSource.slice(-3));
    return normalizeProjectRecord({
        id,
        name,
        workspace,
        drafts,
        undoStack,
        virtualTargets,
    }, { clone: false });
}

function buildMissingSnapshotVirtual(kind, targetName, draftRec, extensionSettings = null) {
    const raw = deepClone(draftRec?.draftPayload || draftRec?.basePayload);
    if (!raw || typeof raw !== 'object') return null;
    const entries = kind === 'preset'
        ? extractPresetEntriesForStitch(raw)
        : extractWorldbookEntriesForStitchFromPayload(raw);
    const groupConfig = kind === 'preset'
        ? discoverPresetPromptGroups(targetName, raw, extensionSettings)
        : null;
    return {
        entries,
        groupConfig,
        rawPayload: raw,
        missingFromHost: true,
        hadUnsavedDraft: Boolean(draftRec?.dirty),
    };
}

/**
 * Plan restoring a saved Stitch project against the host's currently available worldbooks & presets.
 * When a saved target was deleted from SillyTavern, preserves its saved snapshot as a read-only
 * virtual target (or clears the pane safely if no snapshot exists) with clear user warnings.
 */
export function planStitchProjectRestore(
    projectRecord,
    { availableWorldbooks = [], availablePresets = [], extensionSettings = null } = {},
) {
    if (!projectRecord || typeof projectRecord !== 'object') {
        return { ok: false, error: '项目数据无效' };
    }
    const normalized = normalizeProjectRecord(projectRecord, { clone: false });
    const workspace = deepClone(normalized.workspace);
    const wbSet = new Set((availableWorldbooks || []).map((x) => String(x ?? '').trim()).filter(Boolean));
    const presetSet = new Set((availablePresets || []).map((x) => String(x ?? '').trim()).filter(Boolean));

    const hostHasTarget = (kind, target) => {
        if (kind === 'worldbook') return wbSet.has(target);
        if (kind === 'preset') return presetSet.has(target);
        return true;
    };

    const virtualMap = new Map();
    for (const vt of normalized.virtualTargets) {
        virtualMap.set(vt.key, {
            entries: deepClone(vt.entries || []),
            groupConfig: vt.groupConfig ? deepClone(vt.groupConfig) : null,
            rawPayload: vt.rawPayload ? deepClone(vt.rawPayload) : null,
            missingFromHost: Boolean(vt.missingFromHost),
            hadUnsavedDraft: Boolean(vt.hadUnsavedDraft),
        });
    }

    const savedDraftMap = new Map();
    for (const d of normalized.drafts) {
        savedDraftMap.set(d.key, d);
    }

    const promotedKeys = new Set();
    const warnings = [];

    for (const side of ['left', 'right']) {
        const kind = workspace[`${side}Kind`];
        const target = String(workspace[`${side}Target`] ?? '').trim();
        if (kind === 'favorites' || !target) continue;
        const key = stitchDraftKey(kind, target);
        if (virtualMap.has(key)) continue;
        if (hostHasTarget(kind, target)) continue;

        const sideLabel = side === 'left' ? '左栏' : '右栏';
        const kindLabel = kind === 'preset' ? '预设' : '世界书';
        const draftRec = savedDraftMap.get(key) || null;
        const promoted = draftRec ? buildMissingSnapshotVirtual(kind, target, draftRec, extensionSettings) : null;
        if (promoted) {
            virtualMap.set(key, promoted);
            promotedKeys.add(key);
            warnings.push({
                side,
                kind,
                target,
                action: 'preserved-snapshot',
                hadDirtyDraft: Boolean(draftRec.dirty),
                message: `${sideLabel}${kindLabel}「${target}」在酒馆中已删除，已载入项目内保存的只读快照（可通过「另存为副本」恢复）`,
            });
        } else {
            workspace[`${side}Target`] = '';
            warnings.push({
                side,
                kind,
                target,
                action: 'cleared-missing',
                hadDirtyDraft: false,
                message: `${sideLabel}${kindLabel}「${target}」在酒馆中已删除且无可用快照，已清空该栏请重新选择`,
            });
        }
    }

    const draftsMapEntries = [];
    const writableKeys = new Set();
    for (const [key, d] of savedDraftMap.entries()) {
        if (promotedKeys.has(key) || virtualMap.has(key)) continue;
        if (!hostHasTarget(d.kind, d.name)) {
            if (d.dirty) {
                const kindLabel = d.kind === 'preset' ? '预设' : '世界书';
                warnings.push({
                    side: '',
                    kind: d.kind,
                    target: d.name,
                    action: 'dropped-orphan-draft',
                    hadDirtyDraft: true,
                    message: `草稿中的${kindLabel}「${d.name}」在酒馆中已不存在，已跳过该条未保存草稿`,
                });
            }
            continue;
        }
        writableKeys.add(key);
        draftsMapEntries.push([
            key,
            {
                kind: d.kind,
                name: d.name,
                basePayload: deepClone(d.basePayload),
                draftPayload: deepClone(d.draftPayload),
                dirty: Boolean(d.dirty),
                pendingWbGroupAssigns: deepClone(d.pendingWbGroupAssigns || []),
            },
        ]);
    }

    const undoStack = (normalized.undoStack || []).filter((record) => {
        if (!record || typeof record !== 'object') return false;
        const targetKey = String(
            record.targetKey || stitchDraftKey(record.targetKind, record.targetName || record.targetWorldName || ''),
        );
        return writableKeys.has(targetKey);
    }).map((record) => deepClone(record));

    return {
        ok: true,
        workspace,
        draftsMapEntries,
        undoStack,
        virtualTargetsEntries: [...virtualMap.entries()],
        warnings,
        projectMeta: {
            id: normalized.id,
            name: normalized.name,
            updatedAt: normalized.updatedAt,
        },
    };
}

export function formatStitchProjectTime(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return '未知时间';
    const d = new Date(n);
    if (Number.isNaN(d.getTime())) return '未知时间';
    const pad = (v) => String(v).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function summarizeStitchProjectTargets(project) {
    const sideText = (kind, target) => {
        if (kind === 'favorites') return '收藏库';
        if (!target) return '未选';
        return `${kind === 'preset' ? '预设' : '世界书'}·${target}`;
    };
    const left = sideText(project?.leftKind, project?.leftTarget);
    const right = sideText(project?.rightKind, project?.rightTarget);
    return `${left} ↔ ${right}`;
}
