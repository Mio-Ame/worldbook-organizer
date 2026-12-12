const DATABASE_GROUPS = Object.freeze([
    { id: 'db-summary', name: '纪要与总结', category: 'summary' },
    { id: 'db-people', name: '人物', category: 'people' },
    { id: 'db-index', name: '索引', category: 'index' },
    { id: 'db-custom', name: '自定义表格', category: 'custom' },
    { id: 'db-control', name: '数据库控制项（只读）', category: 'control' },
]);

const STRUCTURED_EXPORT_ROLES = new Set(['main', 'row', 'header', 'wrapper_before', 'wrapper_after', 'index']);
const STRUCTURED_EXPORT_MEMORY_ROLES = new Map([
    ['main', 'custom'], ['row', 'custom'], ['header', 'custom'], ['index', 'index'],
]);

const CONTROL_PREFIXES = Object.freeze([
    'TavernDB-ACU-WrapperStart',
    'TavernDB-ACU-WrapperEnd',
    'TavernDB-ACU-MemoryStart',
    'TavernDB-ACU-MemoryEnd',
    'TavernDB-ACU-PersonsHeader',
    'TavernDB-ACU-AgentWorldbookConfig',
    'TavernDB-ACU-AgentWorldbookSnapshot',
    'TavernDB-ACU-AgentFinalGenerationGreenlights',
]);

const MEMORY_PREFIXES = Object.freeze([
    ['TavernDB-ACU-ReadableDataTable', 'custom'],
    ['TavernDB-ACU-OutlineTable', 'index'],
    ['TavernDB-ACU-ImportantPersonsIndex', 'people'],
    ['TavernDB-ACU-CustomExport', 'custom'],
]);

const ISOLATION_PREFIX = /^ACU-\[[^\]\r\n]{1,96}\]-\s*/u;
const EXPORT_MARKER = /<!--\s*ACU_CUSTOM_TABLE_EXPORT_V1\s+([\s\S]*?)\s*-->/u;
const DATABASE_REFRESH_STATES = new Set(['off', 'manual', 'refreshing', 'ready', 'error']);
let databaseAutoGroupingDiagnostic = Object.freeze({ enabled: false, recognizedCount: 0, refreshState: 'off' });

/** Store only the approved aggregate diagnostic fields; never retain book, marker, or entry data. */
export function setDatabaseAutoGroupingDiagnostic({ enabled = false, recognizedCount = 0, refreshState = 'off' } = {}) {
    const count = Number(recognizedCount);
    databaseAutoGroupingDiagnostic = Object.freeze({
        enabled: enabled === true,
        recognizedCount: Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0,
        refreshState: DATABASE_REFRESH_STATES.has(refreshState) ? refreshState : 'off',
    });
}

export function readDatabaseAutoGroupingDiagnostic() {
    return { ...databaseAutoGroupingDiagnostic };
}

export function mergeDatabaseAutoGroupingUndoConfig(undoConfig, currentConfig) {
    const restored = { ...(undoConfig && typeof undoConfig === 'object' ? undoConfig : {}) };
    if (typeof currentConfig?.databaseAutoGrouping === 'boolean') {
        restored.databaseAutoGrouping = currentConfig.databaseAutoGrouping;
    } else {
        delete restored.databaseAutoGrouping;
    }
    return restored;
}

function startsKnownFamily(text, prefix) {
    if (!text.startsWith(prefix)) return false;
    const next = text[prefix.length];
    return next === undefined || /[\s:#_-]/u.test(next);
}

function startsNumberedFamily(text, prefix) {
    if (!text.startsWith(prefix)) return false;
    // WHY: Database-generated Chinese entry families append a numeric slot directly to the marker.
    return /^\d+(?=$|[\s:#_-])/u.test(text.slice(prefix.length));
}

function classifyExportMarker(comment) {
    const match = EXPORT_MARKER.exec(comment);
    if (!match) return null;
    let parsed;
    try {
        parsed = JSON.parse(match[1]);
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
        || parsed.version !== 1 || parsed.kind !== 'custom_table_export'
        || !STRUCTURED_EXPORT_ROLES.has(parsed.role)
        || !['sheetKey', 'tableName', 'entryName'].every((key) => typeof parsed[key] === 'string' && parsed[key].trim())) {
        return null;
    }
    return STRUCTURED_EXPORT_MEMORY_ROLES.get(parsed.role) || 'control';
}

/** Classify only explicit saved-entry markers; never inspect body text, keys, or generated prompt data. */
export function classifyDatabaseEntry(entry) {
    let comment = String(entry?.rawComment ?? entry?.comment ?? '').trim();
    if (!comment) return null;

    const isolation = ISOLATION_PREFIX.exec(comment);
    if (isolation) comment = comment.slice(isolation[0].length).trimStart();

    const markedCategory = classifyExportMarker(comment);
    if (markedCategory) return markedCategory;

    if (CONTROL_PREFIXES.some((prefix) => startsKnownFamily(comment, prefix))) return 'control';
    for (const [prefix, category] of MEMORY_PREFIXES) {
        if (startsKnownFamily(comment, prefix)) return category;
    }

    if (isolation) {
        if (startsKnownFamily(comment, '重要人物条目') || startsNumberedFamily(comment, '重要人物条目')) return 'people';
        if (startsKnownFamily(comment, '总结条目') || startsNumberedFamily(comment, '总结条目')
            || startsKnownFamily(comment, '小总结条目') || startsNumberedFamily(comment, '小总结条目')) return 'summary';
    }
    return null;
}

/** Build view-only groups. Stable IDs are display keys and are never persisted. */
export function deriveDatabaseSections(entries, assignments = {}) {
    const byCategory = new Map(DATABASE_GROUPS.map(({ category }) => [category, []]));
    const readOnlyUids = new Set();
    const seenUids = new Set();
    let classifiedCount = 0;
    let controlCount = 0;

    for (const entry of Array.isArray(entries) ? entries : []) {
        const uid = String(entry?.uid ?? '').trim();
        if (!uid || seenUids.has(uid)) continue;
        const category = classifyDatabaseEntry(entry);
        if (!category) continue;
        seenUids.add(uid);

        if (category === 'control') {
            byCategory.get('control').push(entry);
            readOnlyUids.add(uid);
            controlCount += 1;
            continue;
        }
        if (assignments && Object.hasOwn(assignments, uid) && assignments[uid]) continue;

        byCategory.get(category).push(entry);
        readOnlyUids.add(uid);
        classifiedCount += 1;
    }

    const sections = DATABASE_GROUPS
        .map(({ id, name, category }) => ({ id, name, category, entries: byCategory.get(category) }))
        .filter(({ entries: rows }) => rows.length > 0);

    return { sections, readOnlyUids, classifiedCount, controlCount };
}

/** Keep view-derived memory and control rows out of every bulk host toggle plan. */
export function filterDatabaseTogglePlan(plan, summaries, assignments = {}, { enabled = true } = {}) {
    if (!enabled || !(plan instanceof Map)) return plan;
    const { readOnlyUids } = deriveDatabaseSections(summaries, assignments);
    return new Map([...plan].filter(([uid]) => !readOnlyUids.has(String(uid))));
}

export function filterDatabaseMovableUids(uids, summaries, assignments = {}, { enabled = true } = {}) {
    const liveUids = new Set((Array.isArray(summaries) ? summaries : [])
        .map((entry) => String(entry?.uid ?? '').trim()).filter(Boolean));
    const readOnlyUids = enabled ? deriveDatabaseSections(summaries, assignments).readOnlyUids : new Set();
    const seen = new Set();
    return (Array.isArray(uids) ? uids : []).map((uid) => String(uid ?? '').trim())
        .filter((uid) => uid && !seen.has(uid) && liveUids.has(uid) && !readOnlyUids.has(uid) && seen.add(uid));
}

export function filterDatabaseGroupProposals(proposals, summaries, assignments = {}, { enabled = true, onlyUngrouped = false } = {}) {
    if (!Array.isArray(proposals)) return [];
    const entryByUid = new Map((Array.isArray(summaries) ? summaries : [])
        .map((entry) => [String(entry?.uid ?? '').trim(), entry]));
    return proposals.map((proposal) => {
        let uids = filterDatabaseMovableUids(proposal?.uids, summaries, assignments, { enabled });
        if (enabled) {
            // WHY: A hand-assigned database memory row belongs to its saved group even when a stale preview can still name it.
            uids = uids.filter((uid) => !assignments?.[uid] || !classifyDatabaseEntry(entryByUid.get(uid)));
        }
        return {
            ...proposal,
            uids: onlyUngrouped ? uids.filter((uid) => !Object.hasOwn(assignments || {}, uid) || !assignments[uid]) : uids,
        };
    }).filter((proposal) => proposal.uids.length > 0);
}

/** Keep readonly generated entries at their existing absolute slots during an ordinary row reorder. */
export function preserveDatabaseReadonlySlots(currentUids, proposedUids, readOnlyUids) {
    if (!Array.isArray(proposedUids) || proposedUids.length === 0 || !(readOnlyUids instanceof Set) || !readOnlyUids.size) {
        return proposedUids;
    }
    const movable = proposedUids.filter((uid) => !readOnlyUids.has(String(uid)));
    let cursor = 0;
    return currentUids.map((uid) => readOnlyUids.has(String(uid)) ? uid : (movable[cursor++] ?? uid));
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/gu, (char) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[char]);
}

/** Render a view-only section without the selectors used by writable group or entry handlers. */
export function renderDatabaseSectionHtml(section, { collapsed = false, entries = section?.entries || [], limit = 60 } = {}) {
    if (!section || !Array.isArray(entries) || entries.length === 0) return '';
    const visible = entries.slice(0, Math.max(0, limit));
    const rowsHtml = visible.map((entry) => {
        const title = String(entry?.title ?? entry?.rawComment ?? '').trim() || '未命名条目';
        const keys = Array.isArray(entry?.keys) ? entry.keys.filter(Boolean).join(' · ') : '';
        return `<article class="weg-db-derived-row" aria-readonly="true">
            <span class="weg-db-derived-title">${escapeHtml(title)}</span>
            ${keys ? `<span class="weg-db-derived-keys">${escapeHtml(keys)}</span>` : ''}
            <span class="weg-db-derived-readonly">只读</span>
        </article>`;
    }).join('');
    return `<section class="weg-db-derived-card" data-weg-db-group="${escapeHtml(section.id)}">
        <button type="button" class="weg-db-derived-header" data-weg-db-collapse="${escapeHtml(section.id)}" aria-expanded="${collapsed ? 'false' : 'true'}">
            <i class="fa-solid fa-chevron-${collapsed ? 'right' : 'down'} weg-chevron" aria-hidden="true"></i>
            <span class="weg-db-derived-name">${escapeHtml(section.name)}</span>
            <span class="weg-db-derived-count">${entries.length}</span>
            <span class="weg-db-derived-lock">只读视图</span>
        </button>
        ${collapsed ? '' : `<div class="weg-db-derived-list">${rowsHtml}</div>`}
    </section>`;
}

/** Bind a single callback to the selected book; never inspect or forward callback payloads. */
export function createDatabaseTableUpdateBinding({ getApi = () => globalThis.AutoCardUpdaterAPI, onUpdate = () => {} } = {}) {
    let enabled = false;
    let bookName = '';
    let registeredApi = null;
    let callback = null;
    let registrationGeneration = 0;

    const unregister = () => {
        registrationGeneration += 1;
        if (registeredApi && callback) {
            try { registeredApi.unregisterTableUpdateCallback(callback); } catch { /* old hosts may tear down the API first */ }
        }
        registeredApi = null;
        callback = null;
    };

    const update = ({ enabled: nextEnabled, bookName: nextBookName } = {}) => {
        enabled = Boolean(nextEnabled);
        bookName = enabled ? String(nextBookName ?? '').trim() : '';
        if (!enabled || !bookName) {
            unregister();
            return 'off';
        }

        let api = null;
        try { api = getApi?.() || null; } catch { api = null; }
        if (typeof api?.registerTableUpdateCallback !== 'function'
            || typeof api?.unregisterTableUpdateCallback !== 'function') {
            unregister();
            return 'manual';
        }
        if (registeredApi !== api) {
            unregister();
            const callbackGeneration = ++registrationGeneration;
            const nextCallback = () => {
                if (callbackGeneration === registrationGeneration && registeredApi === api && enabled && bookName) onUpdate(bookName);
            };
            try {
                api.registerTableUpdateCallback(nextCallback);
                registeredApi = api;
                callback = nextCallback;
            } catch {
                try { api.unregisterTableUpdateCallback(nextCallback); } catch { /* best effort after partial registration */ }
                unregister();
                return 'manual';
            }
        }
        return 'callback';
    };

    const dispose = () => {
        enabled = false;
        bookName = '';
        unregister();
    };

    return { update, dispose };
}
